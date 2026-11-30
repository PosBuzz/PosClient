import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SendingWindow } from './sms-compliance';
import { SmsTransactionType } from './sms.types';

export type SmsBlock =
  | { blocked: false }
  | { blocked: true; scope: 'shop' | 'platform'; reason: string };

export interface PlatformControls {
  promotionalPaused: boolean;
  transactionalPaused: boolean;
  reason: string | null;
}

/**
 * The kill switches of PLAN section 20.2: pause one shop's SMS, all promotional sending, or all SMS. They are plain
 * data checked at send time and again when the worker takes a job, so a switch takes effect for work already queued.
 * The super-admin screen comes with Step 3c; the endpoints are in SmsAdminController.
 */
@Injectable()
export class SmsControlsService {
  constructor(private readonly prisma: PrismaService) {}

  async platform(): Promise<PlatformControls> {
    const row = await this.prisma.smsPlatformControl.findUnique({
      where: { id: 1 },
    });
    return {
      promotionalPaused: row?.promotional_paused ?? false,
      transactionalPaused: row?.transactional_paused ?? false,
      reason: row?.reason ?? null,
    };
  }

  async shop(
    consumerId: number,
  ): Promise<{ paused: boolean; reason: string | null }> {
    const row = await this.prisma.smsShopControl.findUnique({
      where: { consumer_id: consumerId },
    });
    return { paused: row?.paused ?? false, reason: row?.reason ?? null };
  }

  /** Is this shop's SMS of this type stopped by the platform switches or the shop's own switch? */
  async check(
    consumerId: number,
    transactionType: SmsTransactionType,
  ): Promise<SmsBlock> {
    const platform = await this.platformBlock(transactionType);
    if (platform.blocked) return platform;
    const shop = await this.shop(consumerId);
    if (shop.paused) {
      return {
        blocked: true,
        scope: 'shop',
        reason: shop.reason ?? 'SMS is paused for this shop.',
      };
    }
    return { blocked: false };
  }

  /** Only the platform switches: a paused platform queue holds its jobs, a paused shop fails them */
  async platformBlock(transactionType: SmsTransactionType): Promise<SmsBlock> {
    const platform = await this.platform();
    const paused =
      platform.transactionalPaused ||
      (transactionType === 'P' && platform.promotionalPaused);
    return paused
      ? {
          blocked: true,
          scope: 'platform',
          reason: platform.reason ?? 'SMS sending is paused.',
        }
      : { blocked: false };
  }

  /** The platform promotional sending window (PLAN 27.4 Q12a): off by default */
  async window(): Promise<SendingWindow> {
    const row = await this.prisma.smsPlatformControl.findUnique({
      where: { id: 1 },
    });
    return {
      enabled: row?.window_enabled ?? false,
      startMinute: row?.window_start_minute ?? 540,
      endMinute: row?.window_end_minute ?? 1200,
    };
  }

  async setWindow(
    change: { enabled?: boolean; startMinute?: number; endMinute?: number },
    adminId: number,
  ): Promise<SendingWindow> {
    const current = await this.window();
    const next = { ...current };
    if (change.enabled !== undefined) next.enabled = change.enabled;
    if (change.startMinute !== undefined) next.startMinute = change.startMinute;
    if (change.endMinute !== undefined) next.endMinute = change.endMinute;
    const valid = (minute: number, max: number) =>
      Number.isInteger(minute) && minute >= 0 && minute <= max;
    if (
      !valid(next.startMinute, 1439) ||
      !valid(next.endMinute, 1440) ||
      next.startMinute >= next.endMinute
    ) {
      throw new BadRequestException(
        'The sending window must start before it ends, within one day (minutes after midnight, Dhaka time).',
      );
    }
    const data = {
      window_enabled: next.enabled,
      window_start_minute: next.startMinute,
      window_end_minute: next.endMinute,
      updated_by_admin_id: adminId,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.smsPlatformControl.upsert({
        where: { id: 1 },
        update: data,
        create: { id: 1, ...data },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'control.window',
          details: { ...next },
        },
      });
    });
    return next;
  }

  async setPlatform(
    change: {
      promotionalPaused?: boolean;
      transactionalPaused?: boolean;
      reason?: string | null;
    },
    adminId: number,
  ): Promise<PlatformControls> {
    await this.prisma.$transaction(async (tx) => {
      const data = {
        ...(change.promotionalPaused === undefined
          ? {}
          : { promotional_paused: change.promotionalPaused }),
        ...(change.transactionalPaused === undefined
          ? {}
          : { transactional_paused: change.transactionalPaused }),
        ...(change.reason === undefined ? {} : { reason: change.reason }),
        updated_by_admin_id: adminId,
      };
      await tx.smsPlatformControl.upsert({
        where: { id: 1 },
        update: data,
        create: { id: 1, ...data },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'control.platform',
          details: { ...change },
        },
      });
    });
    return this.platform();
  }

  async setShop(
    consumerId: number,
    paused: boolean,
    reason: string | null,
    adminId: number,
  ): Promise<{ paused: boolean; reason: string | null }> {
    await this.prisma.$transaction(async (tx) => {
      await tx.smsShopControl.upsert({
        where: { consumer_id: consumerId },
        update: { paused, reason, updated_by_admin_id: adminId },
        create: {
          consumer_id: consumerId,
          paused,
          reason,
          updated_by_admin_id: adminId,
        },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'control.shop',
          consumer_id: consumerId,
          details: { paused, reason },
        },
      });
    });
    return this.shop(consumerId);
  }
}
