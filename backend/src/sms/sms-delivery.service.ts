import { Inject, Injectable, Logger } from '@nestjs/common';
import { SmsDeliveryStatus, SmsMessage } from '@prisma/client';
import { errorMessage } from '../common/utils/error.util';
import { PrismaService } from '../prisma/prisma.service';
import { SmsCreditService } from './sms-credit.service';
import {
  DLR_WINDOW_MS,
  SENDING_STALE_MS,
  UNCONFIRMED_RELEASE_MS,
  nextPollGapMs,
} from './sms-delivery.constants';
import { SmsRateLimiter } from './sms-rate-limiter';
import { SMS_PROVIDER, SmsProvider } from './sms.types';

export interface DeliveryRunResult {
  /** Messages found stuck in SENDING and moved to UNKNOWN */
  swept: number;
  polled: number;
  delivered: number;
  undelivered: number;
  /** UNKNOWN messages the provider confirmed as accepted: now SENT and charged */
  confirmed: number;
  /** UNKNOWN messages nobody could confirm: reservation released, FAILED */
  released: number;
  /** Calls skipped or failed (rate limit, provider error); they are tried again later */
  deferred: number;
}

/** How long a polled message is held for this worker before another worker may look at it (a crash safety net) */
const LEASE_MS = 10 * 60_000;

/**
 * Delivery reports and the clean-up of messages whose outcome is not known (PLAN sections 20.2 and 22.1; D-084). The
 * `dlr.poll` job calls `run` every minute:
 *
 * - **Sweep.** A message in SENDING for more than 10 minutes belongs to a worker that died. We cannot tell whether the
 *   provider got it, so it becomes UNKNOWN with its reservation kept (never resent).
 * - **Poll.** SENT messages are asked about with `/DlrApi` (about 5 minutes after sending, then with growing gaps, up to 48
 *   hours). The answer is recorded; it never changes the money, because MiMSMS charges us on acceptance: a message that is
 *   accepted but never delivered stays charged. UNKNOWN messages with a tracking id are settled by the same call: any final
 *   report proves MiMSMS accepted it, so it becomes SENT and is charged (at our estimate of the segments); "pending" or "not
 *   known" keeps polling until the window ends.
 * - **No tracking id.** The call needs one, so an UNKNOWN message without it cannot be checked. After a day its reservation is
 *   released and it ends as FAILED ("not confirmed"): the shop is not charged for what nobody can prove was sent.
 *
 * Money never moves twice: every settlement first claims the row with a status-guarded update, and the ledger's unique
 * idempotency keys (`sms:<id>:confirm` and `sms:<id>:release`) refuse a repeat.
 */
@Injectable()
export class SmsDeliveryService {
  private readonly logger = new Logger(SmsDeliveryService.name);

  constructor(
    @Inject(SMS_PROVIDER) private readonly provider: SmsProvider | null,
    private readonly prisma: PrismaService,
    private readonly credit: SmsCreditService,
    private readonly limiter: SmsRateLimiter,
  ) {}

  async run(now: Date = new Date(), batch = 100): Promise<DeliveryRunResult> {
    const result: DeliveryRunResult = {
      swept: 0,
      polled: 0,
      delivered: 0,
      undelivered: 0,
      confirmed: 0,
      released: 0,
      deferred: 0,
    };
    result.swept = await this.sweepStuck(now);
    const ids = await this.claimDue(now, batch);
    for (const id of ids) {
      const outcome = await this.settle(id, now);
      if (outcome === 'skipped') continue;
      if (outcome === 'deferred') result.deferred += 1;
      else {
        result.polled += 1;
        if (outcome === 'delivered') result.delivered += 1;
        if (outcome === 'undelivered') result.undelivered += 1;
        if (outcome === 'confirmed') result.confirmed += 1;
        if (outcome === 'released') result.released += 1;
      }
    }
    return result;
  }

  /** Messages a dead worker left in SENDING become UNKNOWN (reservation kept) */
  async sweepStuck(now: Date): Promise<number> {
    const stale = new Date(now.getTime() - SENDING_STALE_MS);
    const moved = await this.prisma.smsMessage.updateMany({
      where: { status: 'SENDING', updated_at: { lt: stale } },
      data: {
        status: 'UNKNOWN',
        error: 'The worker stopped while sending; the outcome is not known',
        dlr_next_at: new Date(now.getTime() + UNCONFIRMED_RELEASE_MS),
      },
    });
    return moved.count;
  }

  /** Takes the next due messages for this run and pushes their due time out, so two workers never poll the same one */
  private async claimDue(now: Date, batch: number): Promise<bigint[]> {
    const lease = new Date(now.getTime() + LEASE_MS);
    const rows = await this.prisma.$queryRaw<{ id: bigint }[]>`
      UPDATE sms_messages SET dlr_next_at = ${lease}, updated_at = ${now}
      WHERE id IN (
        SELECT id FROM sms_messages
        WHERE status IN ('SENT', 'UNKNOWN') AND delivery_status IS NULL
          AND dlr_next_at IS NOT NULL AND dlr_next_at <= ${now}
        ORDER BY dlr_next_at
        LIMIT ${batch}
        FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    return rows.map((row) => row.id);
  }

  private async settle(
    id: bigint,
    now: Date,
  ): Promise<
    | 'skipped'
    | 'deferred'
    | 'pending'
    | 'delivered'
    | 'undelivered'
    | 'confirmed'
    | 'released'
  > {
    const message = await this.prisma.smsMessage.findUnique({ where: { id } });
    if (
      !message ||
      message.delivery_status ||
      !['SENT', 'UNKNOWN'].includes(message.status)
    ) {
      return 'skipped';
    }
    const age =
      now.getTime() - (message.sent_at ?? message.created_at).getTime();
    if (!message.tracking_id || !this.provider) {
      if (message.status === 'UNKNOWN') {
        const released = this.provider
          ? await this.releaseUnconfirmed(message)
          : false;
        return released ? 'released' : 'skipped';
      }
      await this.prisma.smsMessage.update({
        where: { id },
        data: { dlr_next_at: null },
      });
      return 'skipped';
    }

    const wait = await this.limiter.acquire(this.provider.name);
    if (wait > 0) {
      await this.reschedule(message, now, wait);
      return 'deferred';
    }
    let report;
    try {
      report = await this.provider.deliveryReport(
        message.to_number,
        message.tracking_id,
      );
    } catch (error) {
      this.logger.warn(
        `Delivery report for SMS ${message.id} failed: ${errorMessage(error)}`,
      );
      await this.reschedule(message, now, nextPollGapMs(message.dlr_attempts));
      return 'deferred';
    }

    if (report.state === 'DELIVERED' || report.state === 'UNDELIVERED') {
      const final: SmsDeliveryStatus = report.state;
      if (message.status === 'SENT') {
        await this.prisma.smsMessage.updateMany({
          where: { id, status: 'SENT', delivery_status: null },
          data: this.finalFields(final, report.detail, now),
        });
      } else if (
        !(await this.confirmUnknown(message, final, report.detail, now))
      ) {
        return 'skipped';
      } else {
        return 'confirmed';
      }
      return final === 'DELIVERED' ? 'delivered' : 'undelivered';
    }

    // Still pending, or MiMSMS has no record of it yet
    if (age >= DLR_WINDOW_MS) {
      if (message.status === 'SENT') {
        await this.prisma.smsMessage.updateMany({
          where: { id, status: 'SENT', delivery_status: null },
          data: this.finalFields(
            'UNKNOWN',
            report.detail ?? 'No delivery report within 48 hours',
            now,
          ),
        });
        return 'pending';
      }
      return (await this.releaseUnconfirmed(message)) ? 'released' : 'skipped';
    }
    await this.reschedule(message, now, nextPollGapMs(message.dlr_attempts));
    return 'pending';
  }

  private finalFields(
    status: SmsDeliveryStatus,
    detail: string | null,
    now: Date,
  ) {
    return {
      delivery_status: status,
      delivery_detail: detail?.slice(0, 500) ?? null,
      delivered_at: status === 'DELIVERED' ? now : null,
      dlr_next_at: null,
    };
  }

  private async reschedule(
    message: SmsMessage,
    now: Date,
    gapMs: number,
  ): Promise<void> {
    await this.prisma.smsMessage.update({
      where: { id: message.id },
      data: {
        dlr_attempts: { increment: 1 },
        dlr_next_at: new Date(now.getTime() + gapMs),
      },
    });
  }

  /** The provider reported on an UNKNOWN message, so it had accepted it: charge it like any accepted message */
  private async confirmUnknown(
    message: SmsMessage,
    status: SmsDeliveryStatus,
    detail: string | null,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.smsMessage.updateMany({
        where: { id: message.id, status: 'UNKNOWN' },
        data: { status: 'SENT', sent_at: message.sent_at ?? now },
      });
      if (!claimed.count) return false;
      const settled = await this.credit.confirm(tx, {
        consumerId: message.consumer_id,
        messageId: message.id,
        reservedPoisha: message.reserved_poisha,
        actualPoisha: message.segments_estimated * message.unit_price_poisha,
      });
      await tx.smsMessage.update({
        where: { id: message.id },
        data: {
          ...this.finalFields(status, detail, now),
          sms_count: message.segments_estimated,
          reserved_poisha: 0,
          charged_poisha: settled.chargedPoisha,
          error:
            settled.shortfallPoisha > 0
              ? `Charged ${settled.chargedPoisha} of ${settled.chargedPoisha + settled.shortfallPoisha} poisha: balance too low`
              : null,
        },
      });
      return true;
    });
  }

  /** An UNKNOWN message nobody can confirm: give the reservation back and end it as FAILED */
  private async releaseUnconfirmed(message: SmsMessage): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.smsMessage.updateMany({
        where: { id: message.id, status: 'UNKNOWN' },
        data: {
          status: 'FAILED',
          reserved_poisha: 0,
          dlr_next_at: null,
          error: 'Not confirmed by MiMSMS: not charged',
        },
      });
      if (!claimed.count) return false;
      if (message.reserved_poisha > 0) {
        await this.credit.release(tx, {
          consumerId: message.consumer_id,
          messageId: message.id,
          reservedPoisha: message.reserved_poisha,
        });
      }
      return true;
    });
  }
}
