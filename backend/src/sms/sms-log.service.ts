import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  SmsDeliveryStatus,
  SmsMessage,
  SmsMessageStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from './sms-phone';

export interface MessageLogFilter {
  /** A full number (any common Bangladeshi spelling) matches exactly; 4 or more digits match any number containing them */
  to?: string;
  status?: SmsMessageStatus;
  delivery?: SmsDeliveryStatus;
  type?: 'T' | 'P';
  purpose?: string;
  /** Created at or after / before this time. Without `from` the log shows the last 30 days. */
  from?: Date;
  until?: Date;
  /** Keyset paging: pass `nextBefore` of the previous page */
  before?: bigint;
  take?: number;
}

const DAY_MS = 24 * 3600_000;
const DEFAULT_RANGE_MS = 30 * DAY_MS;
/** Dhaka is UTC+6 all year */
const DHAKA_MS = 6 * 3600_000;

/** What a shop reads in the log for a message's state (PLAN 22.5: "Sent, not delivered (charged)", "Rejected (refunded)") */
export function statusLabel(
  status: SmsMessageStatus,
  delivery: SmsDeliveryStatus | null,
): string {
  switch (status) {
    case 'QUEUED':
    case 'SENDING':
      return 'Queued';
    case 'SENT':
      if (delivery === 'DELIVERED') return 'Delivered';
      if (delivery === 'UNDELIVERED') return 'Sent, not delivered (charged)';
      if (delivery === 'UNKNOWN') return 'Sent, no delivery report (charged)';
      return 'Sent';
    case 'UNKNOWN':
      return 'Checking with the operator';
    case 'REJECTED':
      return 'Rejected (refunded)';
    case 'FAILED':
      return 'Failed (not charged)';
    case 'NO_BALANCE':
      return 'Not sent: no balance';
    case 'BLOCKED':
      return 'Not sent: paused';
    case 'OPTED_OUT':
      return 'Not sent: customer opted out';
    case 'CAPPED':
      return 'Not sent: weekly limit reached';
    case 'FLAGGED':
      return 'Held for review';
  }
}

export function presentMessage(row: SmsMessage) {
  return {
    id: String(row.id),
    consumerId: row.consumer_id,
    to: row.to_number,
    senderId: row.sender_id,
    type: row.transaction_type,
    route: row.route,
    purpose: row.purpose,
    body: row.body,
    encoding: row.encoding,
    segments: row.sms_count ?? row.segments_estimated,
    status: row.status,
    deliveryStatus: row.delivery_status,
    label: statusLabel(row.status, row.delivery_status),
    chargedPoisha: row.charged_poisha,
    error: row.error,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    deliveredAt: row.delivered_at,
  };
}

/** Dhaka calendar day (`YYYY-MM-DD`) of a moment */
export function dhakaDay(date: Date): string {
  return new Date(date.getTime() + DHAKA_MS).toISOString().slice(0, 10);
}

/**
 * The message log, its daily roll-up and its retention (PLAN sections 20.3 and 22.5).
 *
 * The log is `sms_messages`, indexed from the shop first (`consumer_id` + time, status, or number), read with keyset paging
 * and a default 30-day window. It is not partitioned: the idempotency key must be unique across all messages, and a
 * partitioned table cannot enforce that without the partition key in it. Instead the nightly retention job deletes finished
 * rows older than `SMS_LOG_RETENTION_MONTHS` (13), and reports read `message_daily_stats`, which the roll-up keeps.
 */
@Injectable()
export class SmsLogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(consumerId: number | null, filter: MessageLogFilter = {}) {
    const take = Math.min(Math.max(filter.take ?? 50, 1), 200);
    const now = Date.now();
    const from = filter.from ?? new Date(now - DEFAULT_RANGE_MS);
    const where: Prisma.SmsMessageWhereInput = {
      ...(consumerId === null ? {} : { consumer_id: consumerId }),
      created_at: {
        gte: from,
        ...(filter.until ? { lt: filter.until } : {}),
      },
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.delivery ? { delivery_status: filter.delivery } : {}),
      ...(filter.type ? { transaction_type: filter.type } : {}),
      ...(filter.purpose ? { purpose: filter.purpose } : {}),
      ...(filter.before === undefined ? {} : { id: { lt: filter.before } }),
    };
    if (filter.to !== undefined && filter.to.trim() !== '') {
      const exact = normalizeBdMobile(filter.to);
      const digits = filter.to.replace(/\D/g, '');
      if (exact) where.to_number = exact;
      else if (digits.length >= 4) where.to_number = { contains: digits };
      else {
        throw new BadRequestException(
          'Type a full mobile number, or at least 4 digits of one.',
        );
      }
    }
    const rows = await this.prisma.smsMessage.findMany({
      where,
      orderBy: { id: 'desc' },
      take: take + 1,
    });
    const page = rows.slice(0, take);
    return {
      messages: page.map(presentMessage),
      nextBefore: rows.length > take ? String(page[page.length - 1].id) : null,
    };
  }

  async get(consumerId: number | null, id: string) {
    let key: bigint;
    try {
      key = BigInt(id);
    } catch {
      throw new NotFoundException('Message not found.');
    }
    const row = await this.prisma.smsMessage.findFirst({
      where: {
        id: key,
        ...(consumerId === null ? {} : { consumer_id: consumerId }),
      },
    });
    if (!row) throw new NotFoundException('Message not found.');
    return presentMessage(row);
  }

  /** Messages held for review, oldest first (super-admin) */
  async flagged() {
    const rows = await this.prisma.smsMessage.findMany({
      where: { status: 'FLAGGED' },
      orderBy: { id: 'asc' },
      take: 200,
    });
    return rows.map((row) => ({
      ...presentMessage(row),
      flagCategory: row.flag_category,
      flagKeyword: row.flag_reason,
    }));
  }

  /** The roll-up for a shop (or every shop when `consumerId` is null), between two Dhaka days inclusive */
  async stats(consumerId: number | null, fromDay: string, toDay: string) {
    const valid = /^\d{4}-\d{2}-\d{2}$/;
    if (!valid.test(fromDay) || !valid.test(toDay) || fromDay > toDay) {
      throw new BadRequestException('Give a date range as YYYY-MM-DD.');
    }
    const rows = await this.prisma.messageDailyStat.findMany({
      where: {
        ...(consumerId === null ? {} : { consumer_id: consumerId }),
        day: { gte: new Date(fromDay), lte: new Date(toDay) },
      },
      orderBy: [{ day: 'asc' }, { route: 'asc' }],
    });
    return rows.map((row) => ({
      consumerId: row.consumer_id,
      day: row.day.toISOString().slice(0, 10),
      route: row.route,
      messages: row.messages,
      segments: row.segments,
      chargedPoisha: row.charged_poisha,
      sent: row.sent,
      delivered: row.delivered,
      undelivered: row.undelivered,
      failed: row.failed,
      noBalance: row.no_balance,
      heldByRules: row.held_by_rules,
    }));
  }

  /**
   * Recomputes the roll-up for the last `days` Dhaka days (default 3: delivery reports arrive for up to 48 hours, so recent
   * days still change). Safe to run any time and any number of times: each day's rows are replaced by what the log says.
   */
  async rollup(now: Date = new Date(), days = 3): Promise<number> {
    const startOfToday =
      Math.floor((now.getTime() + DHAKA_MS) / DAY_MS) * DAY_MS - DHAKA_MS;
    const from = new Date(startOfToday - (days - 1) * DAY_MS);
    const until = new Date(startOfToday + DAY_MS);
    return this.prisma.$executeRaw`
      INSERT INTO message_daily_stats (consumer_id, day, route, messages, segments, charged_poisha, sent, delivered,
                                       undelivered, failed, no_balance, held_by_rules, updated_at)
      SELECT consumer_id, ((created_at + interval '6 hours')::date) AS day, route,
             COUNT(*)::int,
             COALESCE(SUM(sms_count), 0)::int,
             COALESCE(SUM(charged_poisha), 0)::int,
             COUNT(*) FILTER (WHERE status = 'SENT')::int,
             COUNT(*) FILTER (WHERE delivery_status = 'DELIVERED')::int,
             COUNT(*) FILTER (WHERE delivery_status = 'UNDELIVERED')::int,
             COUNT(*) FILTER (WHERE status IN ('REJECTED', 'FAILED', 'BLOCKED'))::int,
             COUNT(*) FILTER (WHERE status = 'NO_BALANCE')::int,
             COUNT(*) FILTER (WHERE status IN ('OPTED_OUT', 'CAPPED', 'FLAGGED'))::int,
             ${now}
      FROM sms_messages
      WHERE created_at >= ${from} AND created_at < ${until}
      GROUP BY consumer_id, ((created_at + interval '6 hours')::date), route
      ON CONFLICT (consumer_id, day, route) DO UPDATE SET
        messages = EXCLUDED.messages, segments = EXCLUDED.segments, charged_poisha = EXCLUDED.charged_poisha,
        sent = EXCLUDED.sent, delivered = EXCLUDED.delivered, undelivered = EXCLUDED.undelivered,
        failed = EXCLUDED.failed, no_balance = EXCLUDED.no_balance, held_by_rules = EXCLUDED.held_by_rules,
        updated_at = EXCLUDED.updated_at`;
  }

  /**
   * Deletes finished messages older than the retention period, in batches. Unfinished ones (queued, sending, unknown) are
   * never deleted: they still hold credit. The roll-up of the old days stays.
   */
  async purgeOld(months: number, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    let total = 0;
    for (;;) {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM sms_messages WHERE id IN (
          SELECT id FROM sms_messages
          WHERE created_at < ${cutoff} AND status NOT IN ('QUEUED', 'SENDING', 'UNKNOWN')
          LIMIT 1000)`;
      total += deleted;
      if (deleted < 1000) return total;
    }
  }
}
