import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, SmsMessage, SmsMessageStatus } from '@prisma/client';
import { errorMessage } from '../common/utils/error.util';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { SmsControlsService } from './sms-controls.service';
import { SmsCreditService } from './sms-credit.service';
import { normalizeBdMobile } from './sms-phone';
import { SmsPricingService } from './sms-pricing.service';
import { queueFor, routeFor } from './sms-routes';
import {
  SMS_PROVIDER,
  SmsJobData,
  SmsProvider,
  SmsSendError,
  SmsTransactionType,
} from './sms.types';

/** Who the message is from. Step 3b resolves this from the sender IDs assigned to the shop; until then a caller (or the default) names it. */
export interface SmsSender {
  id: string;
  masked: boolean;
}

export interface SendSmsInput {
  consumerId: number;
  to: string;
  body: string;
  /** `T` for messages the customer's own activity triggers (OTP, invoice, order update), `P` for campaigns. Never from user input. */
  type: SmsTransactionType;
  /** `invoice:<sale_id>:sms`: sending the same key twice is harmless (a unique index in the database enforces it) */
  idempotencyKey: string;
  sender?: SmsSender;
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
  /** Paused by a kill switch; nothing was charged */
  | { status: 'blocked'; scope: 'shop' | 'platform'; reason: string }
  /** Not sent: no balance ("Not sent: no balance" in the log). Nothing was charged. */
  | {
      status: 'no_balance';
      messageId: string;
      neededPoisha: number;
      availablePoisha: number;
    };

export type ProcessResult =
  | { result: 'skipped' }
  /** A platform switch holds the queue: the worker puts the job back for later and nothing changes */
  | { result: 'paused' }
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

    const sender: SmsSender = input.sender ?? {
      id: this.config.smsDefaultSenderId,
      masked: false,
    };
    const route = routeFor(sender.masked, input.type);
    const quote = await this.pricing.quote(input.consumerId, route, input.body);

    let created: { message: SmsMessage; reserved: boolean };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const message = await tx.smsMessage.create({
          data: {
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
          },
        });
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
        const held = await tx.smsMessage.update({
          where: { id: message.id },
          data: { reserved_poisha: quote.totalPoisha },
        });
        return { message: held, reserved };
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
    const shop = await this.controls.shop(peek.consumer_id);
    if (shop.paused) {
      await this.finish(
        peek,
        'BLOCKED',
        shop.reason ?? 'SMS is paused for this shop.',
      );
      return { result: 'blocked' };
    }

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
    if (this.queue.isEnabled()) {
      try {
        const data: SmsJobData = { message_id: String(message.id) };
        await this.queue.enqueue(queueFor(type), 'send', data, {
          idempotencyKey: message.idempotency_key,
        });
        return 'QUEUED';
      } catch (error) {
        this.logger.warn(
          `Queue unavailable, sending SMS ${message.id} directly: ${errorMessage(error)}`,
        );
      }
    }
    try {
      await this.processMessage(String(message.id), { lastAttempt: true });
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
      // May have been accepted: keep the reservation, never resend. The delivery report settles it (Step 3b).
      await this.prisma.smsMessage.update({
        where: { id: message.id },
        data: { status: 'UNKNOWN', error: failure.message.slice(0, 500) },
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
