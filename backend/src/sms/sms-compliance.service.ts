import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SmsOptOutSource } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BannedKeyword,
  DEFAULT_PROMO_CAP_PER_WEEK,
  PROMO_CAP_WINDOW_MS,
  findBannedKeyword,
} from './sms-compliance';
import { normalizeBdMobile } from './sms-phone';

type Db = Prisma.TransactionClient | PrismaService;

export interface ShopSmsSettings {
  /** What applies: the shop's own number, or the platform default (2) */
  promoCapPerWeek: number;
  /** Whether the shop set its own cap */
  customCap: number | null;
  optOutFooter: boolean;
}

/**
 * The compliance rules that need data (PLAN sections 22.4 and 23.5): opt-outs, the weekly promotional cap per customer,
 * the banned-content list. The pure parts (language advice, matching, the sending window) are in sms-compliance.ts.
 * Opt-outs and the cap apply to promotional messages only; a transactional message (OTP, invoice) always goes.
 */
@Injectable()
export class SmsComplianceService {
  constructor(private readonly prisma: PrismaService) {}

  // --------------------------------------------------------------- settings

  async settings(consumerId: number): Promise<ShopSmsSettings> {
    const row = await this.prisma.smsShopSettings.findUnique({
      where: { consumer_id: consumerId },
    });
    return {
      promoCapPerWeek: row?.promo_cap_per_week ?? DEFAULT_PROMO_CAP_PER_WEEK,
      customCap: row?.promo_cap_per_week ?? null,
      optOutFooter: row?.opt_out_footer ?? false,
    };
  }

  /** `promoCapPerWeek: null` goes back to the platform default */
  async updateSettings(
    consumerId: number,
    change: { promoCapPerWeek?: number | null; optOutFooter?: boolean },
  ): Promise<ShopSmsSettings> {
    const cap = change.promoCapPerWeek;
    if (cap !== undefined && cap !== null) {
      if (!Number.isInteger(cap) || cap < 1 || cap > 100) {
        throw new BadRequestException(
          'The weekly promotional limit must be a whole number from 1 to 100.',
        );
      }
    }
    const data = {
      ...(cap === undefined ? {} : { promo_cap_per_week: cap }),
      ...(change.optOutFooter === undefined
        ? {}
        : { opt_out_footer: change.optOutFooter }),
    };
    await this.prisma.smsShopSettings.upsert({
      where: { consumer_id: consumerId },
      update: data,
      create: { consumer_id: consumerId, ...data },
    });
    return this.settings(consumerId);
  }

  // --------------------------------------------------------------- opt-outs

  async isOptedOut(consumerId: number, phone: string): Promise<boolean> {
    const found = await this.prisma.smsOptOut.findUnique({
      where: { consumer_id_phone: { consumer_id: consumerId, phone } },
      select: { id: true },
    });
    return found !== null;
  }

  /** Adds a number to the shop's opt-out list; adding it twice changes nothing. Used by STOP replies and unsubscribe links too. */
  async optOut(
    consumerId: number,
    rawPhone: string,
    source: SmsOptOutSource = 'MANUAL',
  ): Promise<{ phone: string; added: boolean }> {
    const phone = normalizeBdMobile(rawPhone);
    if (!phone) {
      throw new BadRequestException('That is not a Bangladeshi mobile number.');
    }
    const result = await this.prisma.smsOptOut.createMany({
      data: [{ consumer_id: consumerId, phone, source }],
      skipDuplicates: true,
    });
    return { phone, added: result.count > 0 };
  }

  async removeOptOut(consumerId: number, rawPhone: string): Promise<void> {
    const phone = normalizeBdMobile(rawPhone);
    if (!phone) {
      throw new BadRequestException('That is not a Bangladeshi mobile number.');
    }
    const result = await this.prisma.smsOptOut.deleteMany({
      where: { consumer_id: consumerId, phone },
    });
    if (!result.count) {
      throw new NotFoundException('That number is not on the opt-out list.');
    }
  }

  async listOptOuts(
    consumerId: number,
    options: { before?: number; take?: number } = {},
  ) {
    const take = Math.min(Math.max(options.take ?? 50, 1), 200);
    const rows = await this.prisma.smsOptOut.findMany({
      where: {
        consumer_id: consumerId,
        ...(options.before === undefined ? {} : { id: { lt: options.before } }),
      },
      orderBy: { id: 'desc' },
      take: take + 1,
    });
    const page = rows.slice(0, take);
    return {
      entries: page.map((row) => ({
        id: row.id,
        phone: row.phone,
        source: row.source,
        createdAt: row.created_at,
      })),
      nextBefore: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  // -------------------------------------------------------------------- cap

  /**
   * How many promotional messages to this number are still counted against the weekly cap: those queued, sending, sent or
   * unknown in the last 7 days. A message that was refused or never sent does not use up the allowance.
   */
  async promoCount(
    db: Db,
    consumerId: number,
    phone: string,
    now: Date = new Date(),
  ): Promise<number> {
    return db.smsMessage.count({
      where: {
        consumer_id: consumerId,
        to_number: phone,
        transaction_type: 'P',
        status: { in: ['QUEUED', 'SENDING', 'SENT', 'UNKNOWN'] },
        created_at: { gt: new Date(now.getTime() - PROMO_CAP_WINDOW_MS) },
      },
    });
  }

  // --------------------------------------------------------- banned keywords

  async findBanned(body: string): Promise<BannedKeyword | null> {
    const keywords = await this.prisma.smsBannedKeyword.findMany({
      where: { active: true },
      select: { keyword: true, category: true },
    });
    return findBannedKeyword(body, keywords);
  }

  listKeywords() {
    return this.prisma.smsBannedKeyword.findMany({ orderBy: { id: 'asc' } });
  }

  async addKeyword(keyword: string, category: string, adminId: number) {
    const text = keyword.trim().toLowerCase();
    if (!text) throw new BadRequestException('The keyword cannot be empty.');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.smsBannedKeyword.create({
          data: { keyword: text, category: category.trim() || 'other' },
        });
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: adminId,
            action: 'keyword.add',
            details: { keyword: text, category },
          },
        });
        return row;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('That keyword is already on the list.');
      }
      throw error;
    }
  }

  async setKeywordActive(id: number, active: boolean, adminId: number) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.smsBannedKeyword.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Keyword not found.');
      const row = await tx.smsBannedKeyword.update({
        where: { id },
        data: { active },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: active ? 'keyword.enable' : 'keyword.disable',
          details: { keyword: existing.keyword },
        },
      });
      return row;
    });
  }
}
