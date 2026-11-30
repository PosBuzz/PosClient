import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SmsMessage, SmsMessageStatus } from '@prisma/client';
import { errorMessage } from '../common/utils/error.util';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { msUntilWindowOpens } from './sms-compliance';
import { SmsComplianceService } from './sms-compliance.service';
import { SmsControlsService } from './sms-controls.service';
import { SmsCreditService } from './sms-credit.service';
import {
  DLR_FIRST_DELAY_MS,
  UNCONFIRMED_RELEASE_MS,
} from './sms-delivery.constants';
import { normalizeBdMobile } from './sms-phone';
import { SmsPricingService } from './sms-pricing.service';
import { SmsRateLimiter } from './sms-rate-limiter';
import { queueFor, routeFor } from './sms-routes';
import { SmsSenderService } from './sms-sender.service';
import {
  SMS_PROVIDER,
  SmsJobData,
  SmsProvider,
  SmsSendError,
  SmsSender,
  SmsTransactionType,
} from './sms.types';

export type { SmsSender } from './sms.types';

export interface SendSmsInput {
  consumerId: number;
  to: string;
  body: string;
  /** `T` for messages the customer's own activity triggers (OTP, invoice, order update), `P` for campaigns. Never from user input. */
  type: SmsTransactionType;
  /** `invoice:<sale_id>:sms`: sending the same key twice is harmless (a unique index in the database enforces it) */
  idempotencyKey: string;
  /**
   * Asks for one of the sender IDs the shop may use (assigned to it, or shared). Leave it out to use the shop's default for
   * the message type. A sender the shop may not use is refused; the masked flag always comes from the sender list.
   */
  senderId?: string;
  /** What the message is for (`invoice`, `otp`, `order_update`, `campaign`...), shown in the log */
  purpose?: string;
}

export type SmsSendOutcome =
  /** Reserved, recorded and handed on: `messageStatus` is QUEUED (a worker will send it) or already final (sent inline) */
  | {
      status: 'accepted';
      messageId: string;
      messageStatus: SmsMessageStatus;
    }
  /** The key was used before; nothing was charged or sent again */
  | { status: 'duplicate'; messageId: string; messageStatus: SmsMessageStatus }
  | { status: 'no_provider' }
  | { status: 'invalid_number' }
  /** The shop asked for a sender ID it may not use */
  | { status: 'sender_not_allowed' }
  /** No sender ID is available to this shop: super-admin has not assigned one and no shared one exists */
  | { status: 'no_sender' }
  /** Kept in the log but not sent and not charged (compliance, PLAN 22.4 and 23.5) */
  | {
      status: 'opted_out' | 'capped' | 'flagged';
      messageId: string;
      messageStatus: SmsMessageStatus;
    }
  /** Paused by a kill switch; nothing was charged */
  | { status: 'blocked'; scope: 'shop' | 'platform'; reason: string }
  /** Not sent: no balance ("Not sent: no balance" in the log). Nothing was charged. */
  | {
      status: 'no_balance';
      messageId: string;
      neededPoisha: number;
      availablePoisha: number;
    };

interface HeldReason {
  status: Extract<SmsMessageStatus, 'OPTED_OUT' | 'CAPPED' | 'FLAGGED'>;
  error: string;
  category?: string;
  reason?: string;
}

export type ProcessResult =
  | { result: 'skipped' }
  /** A platform switch, the sending window or the provider rate limit holds the job: the worker puts it back for `delayMs` and nothing changes */
  | { result: 'paused'; delayMs?: number }
  | { result: 'blocked' }
  | { result: 'sent'; chargedPoisha: number }
  | { result: 'rejected'; error: string }
  | { result: 'unknown'; error: string };

/** How long a job waits before the worker looks at a paused queue again */
export const SMS_PAUSE_RECHECK_MS = 30_000;

/**
 * The SMS send pipeline (PLAN sections 20.2 and 22.2).
 *
 * `send` validates, checks the kill switches, writes the message row and reserves credit in ONE transaction, then puts a job
 * on `sms.transactional` or `sms.promotional` (or sends inline when Redis is off). The worker calls `processMessage`.
 *
 * What the provider's answer means for the money:
 * - accepted: confirm the reservation with the real `sms_Count`; no refund later if the phone never receives it;
 * - rejected (invalid number, validation): release the reservation, the shop pays nothing;
 * - timed out or reset after sending: the message is UNKNOWN and the reservation stays held. MiMSMS has no idempotency
 *   key, so it is never retried blindly; Step 3b's delivery-report poll settles it;
 * - never reached MiMSMS (connection refused, 429): safe to retry. After the last attempt the reservation is released.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(
    @Inject(SMS_PROVIDER) private readonly provider: SmsProvider | null,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly pricing: SmsPricingService,
    private readonly credit: SmsCreditService,
    private readonly controls: SmsControlsService,
    private readonly senders: SmsSenderService,
    private readonly compliance: SmsComplianceService,
    private readonly limiter: SmsRateLimiter,
  ) {}

  /** True when SMS can be sent at all */
  isConfigured(): boolean {
    return this.provider !== null;
  }

  /** Master balance at the provider, for the super-admin screen and the hourly monitor */
  async providerBalance() {
    if (!this.provider) return null;
    return this.provider.balance();
  }

  async send(input: SendSmsInput): Promise<SmsSendOutcome> {
    if (!this.provider) return { status: 'no_provider' };
    const to = normalizeBdMobile(input.to);
    if (!to) return { status: 'invalid_number' };

    const existing = await this.prisma.smsMessage.findUnique({
      where: { idempotency_key: input.idempotencyKey },
    });
    if (existing) return this.duplicate(existing);

    const block = await this.controls.check(input.consumerId, input.type);
    if (block.blocked) {
      return { status: 'blocked', scope: block.scope, reason: block.reason };
    }

    // Only a sender the shop may use; the dev default applies to the in-memory mock alone
    const resolved = await this.senders.resolve(
      input.consumerId,
      input.type,
      input.senderId,
      this.provider.name === 'mock' ? this.config.smsDefaultSenderId : null,
    );
    if (!resolved.ok) return { status: resolved.reason };
    const sender: SmsSender = resolved.sender;
    const route = routeFor(sender.masked, input.type);
    const quote = await this.pricing.quote(input.consumerId, route, input.body);

    // Compliance (PLAN 22.4, 23.5): promotional messages only. A transactional message is never held back by these rules.
    let held: HeldReason | null = null;
    if (input.type === 'P') {
      if (await this.compliance.isOptedOut(input.consumerId, to)) {
        held = {
          status: 'OPTED_OUT',
          error: 'Not sent: the customer opted out',
        };
      } else {
        const banned = await this.compliance.findBanned(input.body);
        if (banned) {
          held = {
            status: 'FLAGGED',
            error: 'Held for review: the text contains restricted content',
            category: banned.category,
            reason: banned.keyword,
          };
        }
      }
    }

    let created: { message: SmsMessage; reserved: boolean };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const data = {
          consumer_id: input.consumerId,
          idempotency_key: input.idempotencyKey,
          route,
          transaction_type: input.type,
          sender_id: sender.id,
          to_number: to,
          body: input.body,
          encoding: quote.encoding,
          segments_estimated: quote.segments,
          unit_price_poisha: quote.unitPoisha,
          provider: this.provider?.name,
          purpose: input.purpose ?? null,
        };
        const keep = async (reason: HeldReason) => ({
          message: await tx.smsMessage.create({
            data: {
              ...data,
              status: reason.status,
              error: reason.error,
              flag_category: reason.category ?? null,
              flag_reason: reason.reason ?? null,
            },
          }),
          reserved: false,
        });
        if (held) return keep(held);
        if (input.type === 'P') {
          // Two promotional sends to one number at once must not both slip under the cap
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${input.consumerId}::int, hashtext(${to}))`;
          const { promoCapPerWeek } = await this.compliance.settings(
            input.consumerId,
          );
          const used = await this.compliance.promoCount(
            tx,
            input.consumerId,
            to,
          );
          if (used >= promoCapPerWeek) {
            return keep({
              status: 'CAPPED',
              error: `Not sent: ${promoCapPerWeek} promotional messages a week is the limit for this customer`,
            });
          }
        }
        const message = await tx.smsMessage.create({ data });
        const reserved = await this.credit.reserve(tx, {
          consumerId: input.consumerId,
          messageId: message.id,
          amountPoisha: quote.totalPoisha,
        });
        if (!reserved) {
          const failed = await tx.smsMessage.update({
            where: { id: message.id },
            data: { status: 'NO_BALANCE', error: 'Not sent: no balance' },
          });
          return { message: failed, reserved };
        }
        const queued = await tx.smsMessage.update({
          where: { id: message.id },
          data: { reserved_poisha: quote.totalPoisha },
        });
        return { message: queued, reserved };
      });
    } catch (error) {
      // Two callers with the same key at once: the loser hits the unique index and reports the winner's row
      if (isUniqueViolation(error)) {
        const winner = await this.prisma.smsMessage.findUnique({
          where: { idempotency_key: input.idempotencyKey },
        });
        if (winner) return this.duplicate(winner);
      }
      throw error;
    }

    const { message } = created;
    if (['OPTED_OUT', 'CAPPED', 'FLAGGED'].includes(message.status)) {
      return {
        status: message.status.toLowerCase() as
          | 'opted_out'
          | 'capped'
          | 'flagged',
        messageId: String(message.id),
        messageStatus: message.status,
      };
    }
    if (!created.reserved) {
      const balance = await this.credit.balance(input.consumerId);
      return {
        status: 'no_balance',
        messageId: String(message.id),
        neededPoisha: quote.totalPoisha,
        availablePoisha: balance.balancePoisha,
      };
    }
    const messageStatus = await this.dispatch(message);
    return {
      status: 'accepted',
      messageId: String(message.id),
      messageStatus,
    };
  }

  /**
   * Super-admin review of a message held for its content. Approving reserves the credit now (with the price quoted when it
   * was written) and sends it; rejecting ends it with no charge. Either way the reviewer is recorded and audited.
   */
  async reviewHeld(
    messageId: string,
    decision: { approve: boolean; reason?: string },
    adminId: number,
  ): Promise<{ status: SmsMessageStatus }> {
    let id: bigint;
    try {
      id = BigInt(messageId);
    } catch {
      throw new NotFoundException('Message not found.');
    }
    const row = await this.prisma.smsMessage.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Message not found.');
    const reviewed = {
      reviewed_by_admin_id: adminId,
      reviewed_at: new Date(),
    };
    if (!decision.approve) {
      const moved = await this.prisma.$transaction(async (tx) => {
        const result = await tx.smsMessage.updateMany({
          where: { id, status: 'FLAGGED' },
          data: {
            ...reviewed,
            status: 'REJECTED',
            error:
              `Rejected by review${decision.reason ? `: ${decision.reason}` : ''}`.slice(
                0,
                500,
              ),
          },
        });
        if (result.count) {
          await tx.smsAdminAudit.create({
            data: {
              actor_admin_id: adminId,
              action: 'flag.reject',
              consumer_id: row.consumer_id,
              details: {
                message_id: messageId,
                reason: decision.reason ?? null,
              },
            },
          });
        }
        return result.count;
      });
      if (!moved) {
        throw new ConflictException('This message is not waiting for review.');
      }
      return { status: 'REJECTED' };
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      const result = await tx.smsMessage.updateMany({
        where: { id, status: 'FLAGGED' },
        data: { ...reviewed, status: 'QUEUED', error: null },
      });
      if (!result.count) return null;
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'flag.approve',
          consumer_id: row.consumer_id,
          details: { message_id: messageId },
        },
      });
      // An opt-out added while the message waited still wins
      const optedOut = await tx.smsOptOut.findUnique({
        where: {
          consumer_id_phone: {
            consumer_id: row.consumer_id,
            phone: row.to_number,
          },
        },
      });
      if (optedOut) {
        return tx.smsMessage.update({
          where: { id },
          data: {
            status: 'OPTED_OUT',
            error: 'Not sent: the customer opted out',
          },
        });
      }
      const total = row.segments_estimated * row.unit_price_poisha;
      const reserved = await this.credit.reserve(tx, {
        consumerId: row.consumer_id,
        messageId: id,
        amountPoisha: total,
      });
      if (!reserved) {
        return tx.smsMessage.update({
          where: { id },
          data: { status: 'NO_BALANCE', error: 'Not sent: no balance' },
        });
      }
      return tx.smsMessage.update({
        where: { id },
        data: { reserved_poisha: total },
      });
    });
    if (!outcome) {
      throw new ConflictException('This message is not waiting for review.');
    }
    if (outcome.status !== 'QUEUED') return { status: outcome.status };
    return { status: await this.dispatch(outcome) };
  }

  /**
   * Runs one message through the provider. Called by the worker for each job, and directly when Redis is off.
   * Safe to call again for the same message: a claim step lets only one caller send it.
   * Throws `SmsSendError` (transient) when the request certainly never reached the provider, so the queue retries.
   */
  async processMessage(
    messageId: string,
    options: { lastAttempt?: boolean } = {},
  ): Promise<ProcessResult> {
    if (!this.provider) return { result: 'skipped' };
    const id = BigInt(messageId);
    const peek = await this.prisma.smsMessage.findUnique({ where: { id } });
    if (!peek || peek.status !== 'QUEUED') return { result: 'skipped' };

    // Kill switches are read again here: a switch turned on after the job was queued must still stop it
    const type = peek.transaction_type as SmsTransactionType;
    if ((await this.controls.platformBlock(type)).blocked) {
      return { result: 'paused' };
    }
    if (type === 'P') {
      const wait = msUntilWindowOpens(new Date(), await this.controls.window());
      if (wait > 0) return { result: 'paused', delayMs: wait };
    }
    const shop = await this.controls.shop(peek.consumer_id);
    if (shop.paused) {
      await this.finish(
        peek,
        'BLOCKED',
        shop.reason ?? 'SMS is paused for this shop.',
      );
      return { result: 'blocked' };
    }

    // The provider's call limit is shared by every worker; a job over it waits for the next second
    const limited = await this.limiter.acquire(this.provider.name);
    if (limited > 0) return { result: 'paused', delayMs: limited };

    const claimed = await this.prisma.smsMessage.updateMany({
      where: { id, status: 'QUEUED' },
      data: { status: 'SENDING', attempts: { increment: 1 } },
    });
    if (!claimed.count) return { result: 'skipped' };

    let batch;
    try {
      batch = await this.provider.sendOne({
        senderId: peek.sender_id,
        transactionType: type,
        to: peek.to_number,
        message: peek.body,
      });
    } catch (error) {
      return this.afterProviderError(peek, error, options.lastAttempt ?? false);
    }

    const accepted = batch.accepted.find((row) => row.to === peek.to_number);
    if (!accepted) {
      const error =
        batch.rejected.find((row) => row.to === peek.to_number)?.error ??
        'MiMSMS did not accept the number';
      await this.finish(peek, 'REJECTED', error, batch.trxnId);
      return { result: 'rejected', error };
    }
    const actual = accepted.smsCount * peek.unit_price_poisha;
    const charged = await this.prisma.$transaction(async (tx) => {
      const settled = await this.credit.confirm(tx, {
        consumerId: peek.consumer_id,
        messageId: id,
        reservedPoisha: peek.reserved_poisha,
        actualPoisha: actual,
      });
      await tx.smsMessage.update({
        where: { id },
        data: {
          status: 'SENT',
          sent_at: new Date(),
          trxn_id: batch.trxnId,
          tracking_id: accepted.trackingId,
          sms_count: accepted.smsCount,
          lang_type: accepted.langType,
          reserved_poisha: 0,
          charged_poisha: settled.chargedPoisha,
          // The delivery report is available about 5 minutes after sending
          dlr_next_at: new Date(Date.now() + DLR_FIRST_DELAY_MS),
          error:
            settled.shortfallPoisha > 0
              ? `Charged ${settled.chargedPoisha} of ${actual} poisha: balance too low`
              : null,
        },
      });
      return settled.chargedPoisha;
    });
    return { result: 'sent', chargedPoisha: charged };
  }

  /** Hands a new message to the queue, or sends it now when there is no queue. Returns the status it ends in. */
  private async dispatch(message: SmsMessage): Promise<SmsMessageStatus> {
    const type = message.transaction_type as SmsTransactionType;
    // Outside the platform sending window (when super-admin turned one on) a promotional message waits for it to open
    const delayMs =
      type === 'P'
        ? msUntilWindowOpens(new Date(), await this.controls.window())
        : 0;
    if (this.queue.isEnabled()) {
      try {
        const data: SmsJobData = { message_id: String(message.id) };
        await this.queue.enqueue(queueFor(type), 'send', data, {
          idempotencyKey: message.idempotency_key,
          delayMs: delayMs || undefined,
        });
        return 'QUEUED';
      } catch (error) {
        this.logger.warn(
          `Queue unavailable, sending SMS ${message.id} directly: ${errorMessage(error)}`,
        );
      }
    }
    try {
      const outcome = await this.processMessage(String(message.id), {
        lastAttempt: true,
      });
      // With no queue nothing can bring a held message back later, so it ends here and the credit is released
      if (outcome.result === 'paused') {
        await this.finish(
          message,
          'BLOCKED',
          'Not sent: sending is paused or outside the sending hours',
        );
      }
    } catch (error) {
      this.logger.warn(
        `Direct send of SMS ${message.id} failed: ${errorMessage(error)}`,
      );
    }
    const latest = await this.prisma.smsMessage.findUniqueOrThrow({
      where: { id: message.id },
      select: { status: true },
    });
    return latest.status;
  }

  private async afterProviderError(
    message: SmsMessage,
    error: unknown,
    lastAttempt: boolean,
  ): Promise<ProcessResult> {
    const failure =
      error instanceof SmsSendError
        ? error
        : new SmsSendError(errorMessage(error), 'unknown');
    if (failure.kind === 'rejected') {
      await this.finish(message, 'REJECTED', failure.message);
      return { result: 'rejected', error: failure.message };
    }
    if (failure.kind === 'unknown') {
      // May have been accepted: keep the reservation, never resend. The delivery-report poll settles it (SmsDeliveryService);
      // with no tracking id it cannot be checked, so the poll gives the reservation back after a day.
      await this.prisma.smsMessage.update({
        where: { id: message.id },
        data: {
          status: 'UNKNOWN',
          error: failure.message.slice(0, 500),
          dlr_next_at: new Date(
            Date.now() +
              (message.tracking_id
                ? DLR_FIRST_DELAY_MS
                : UNCONFIRMED_RELEASE_MS),
          ),
        },
      });
      return { result: 'unknown', error: failure.message };
    }
    if (lastAttempt) {
      await this.finish(message, 'FAILED', failure.message);
    } else {
      await this.prisma.smsMessage.update({
        where: { id: message.id },
        data: { status: 'QUEUED', error: failure.message.slice(0, 500) },
      });
    }
    throw failure;
  }

  /** Ends a message without charge: releases its reservation and records why */
  private async finish(
    message: SmsMessage,
    status: Extract<SmsMessageStatus, 'REJECTED' | 'FAILED' | 'BLOCKED'>,
    error: string,
    trxnId: string | null = null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (message.reserved_poisha > 0) {
        await this.credit.release(tx, {
          consumerId: message.consumer_id,
          messageId: message.id,
          reservedPoisha: message.reserved_poisha,
        });
      }
      await tx.smsMessage.update({
        where: { id: message.id },
        data: {
          status,
          error: error.slice(0, 500),
          reserved_poisha: 0,
          trxn_id: trxnId,
        },
      });
    });
  }

  private duplicate(row: SmsMessage): SmsSendOutcome {
    return {
      status: 'duplicate',
      messageId: String(row.id),
      messageStatus: row.status,
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
