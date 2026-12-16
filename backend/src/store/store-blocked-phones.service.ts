import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { writeStoreAudit } from './store-provisioning';

export interface BlockedPhoneActor {
  userId?: number | null;
  ip?: string | null;
}

/** The shop's list of phone numbers its web checkout refuses (PLAN 6 fake-order controls); numbers are kept as 01XXXXXXXXX */
@Injectable()
export class StoreBlockedPhonesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(consumerId: number) {
    const rows = await this.prisma.storeBlockedPhone.findMany({
      where: { consumer_id: consumerId },
      orderBy: { id: 'desc' },
      select: { id: true, phone: true, reason: true, created_at: true },
    });
    return rows.map((row) => ({
      ...row,
      created_at: row.created_at.toISOString(),
    }));
  }

  async add(
    consumerId: number,
    input: { phone: string; reason?: string },
    actor: BlockedPhoneActor = {},
  ) {
    const international = normalizeBdMobile(input.phone);
    if (!international) {
      throw new BadRequestException(
        'Enter a Bangladesh mobile number, like 01712345678.',
      );
    }
    const phone = international.slice(2);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.storeBlockedPhone.findUnique({
        where: { consumer_id_phone: { consumer_id: consumerId, phone } },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException('That number is already blocked.');
      }
      const row = await tx.storeBlockedPhone.create({
        data: {
          consumer_id: consumerId,
          phone,
          reason: input.reason?.trim() || null,
          created_by: actor.userId ?? null,
        },
        select: { id: true, phone: true, reason: true, created_at: true },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        action: 'blocked_phone.added',
        entity: 'blocked_phone',
        entityId: row.id,
        ip: actor.ip,
      });
      return { ...row, created_at: row.created_at.toISOString() };
    });
  }

  async remove(consumerId: number, id: number, actor: BlockedPhoneActor = {}) {
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.storeBlockedPhone.deleteMany({
        where: { id, consumer_id: consumerId },
      });
      if (removed.count === 0) {
        throw new NotFoundException('That blocked number was not found.');
      }
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        action: 'blocked_phone.removed',
        entity: 'blocked_phone',
        entityId: id,
        ip: actor.ip,
      });
    });
    return { success: true };
  }
}
