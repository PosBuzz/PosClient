import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '../config/config.service';
import { errorMessage } from '../common/utils/error.util';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import {
  EMAIL_PROVIDER,
  EmailMessage,
  EmailProvider,
  EmailSendError,
  SendOutcome,
} from './email.types';
import {
  EmailSuppressionService,
  normalizeEmail,
} from './email-suppression.service';

export interface SendOptions {
  /**
   * Makes a repeat of the same logical mail harmless (`invoice:42:email`): it is the queue job id and the provider's
   * Idempotency-Key. Without one a random key is used, so each call is a distinct mail.
   */
  idempotencyKey?: string;
  /**
   * Send now over the provider instead of through the queue. Used for sign-in codes: the code would otherwise sit in
   * Redis, and a code that arrives after a queue delay is useless. The caller sees a send failure at once.
   */
  direct?: boolean;
}

/**
 * The one way business code sends mail (docs/online-store/PLAN.md section 21.1).
 *
 * - No provider configured: nothing is sent and the caller is told (`no_provider`); the API still works.
 * - A suppressed address is never emailed (`suppressed`), and the refusal is logged.
 * - With Redis on, mail goes through the `email.transactional` queue (retries, backoff, dead letters from Step 1d) and a
 *   worker sends it. With Redis off, or when adding to the queue fails, or with `direct: true`, it is sent right here.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    @Inject(EMAIL_PROVIDER) private readonly provider: EmailProvider | null,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly suppression: EmailSuppressionService,
    private readonly queue: QueueService,
  ) {}

  /** True when mail can be sent at all. Two-step login is enforced only then. */
  isConfigured(): boolean {
    return this.provider !== null;
  }

  async send(
    message: EmailMessage,
    options: SendOptions = {},
  ): Promise<SendOutcome> {
    if (!this.provider) return { status: 'no_provider' };
    const to = normalizeEmail(message.to);
    const prepared: EmailMessage = { ...message, to };
    if (await this.suppression.isSuppressed(to)) {
      await this.log(to, message.kind, 'SUPPRESSED', null, null);
      return { status: 'suppressed' };
    }
    const idempotencyKey =
      options.idempotencyKey ?? `${message.kind}:${randomUUID()}`;
    if (!options.direct && this.queue.isEnabled()) {
      try {
        // Campaign mail has its own queue, so a big campaign never waits in front of a sign-in code or an invoice (D-112)
        await this.queue.enqueue(
          message.stream === 'campaign'
            ? 'email.campaign'
            : 'email.transactional',
          message.kind,
          { message: prepared, idempotency_key: idempotencyKey },
          { idempotencyKey },
        );
        return { status: 'queued' };
      } catch (error) {
        this.logger.warn(
          `Queue unavailable, sending ${message.kind} directly: ${errorMessage(error)}`,
        );
      }
    }
    return this.deliver(prepared, idempotencyKey);
  }

  /**
   * Hands one mail to the provider and records it. Called directly for direct sends and by the worker's
   * `email.transactional` processor. It re-checks the suppression list because a job can wait in the queue while a
   * bounce arrives. Throws EmailSendError when the provider fails (the queue retries it when `retryable`).
   */
  async deliver(
    message: EmailMessage,
    idempotencyKey: string,
  ): Promise<SendOutcome> {
    if (!this.provider) return { status: 'no_provider' };
    if (await this.suppression.isSuppressed(message.to)) {
      await this.log(
        message.to,
        message.kind,
        'SUPPRESSED',
        null,
        null,
        message.stream,
        message.context,
      );
      return { status: 'suppressed' };
    }
    try {
      const result = await this.provider.send(
        {
          ...message,
          from: message.from ?? this.config.emailFrom,
          replyTo: message.replyTo ?? this.config.emailReplyTo,
        },
        { idempotencyKey },
      );
      await this.log(
        message.to,
        message.kind,
        'SENT',
        result.providerMessageId,
        null,
        message.stream,
        message.context,
      );
      return { status: 'sent', providerMessageId: result.providerMessageId };
    } catch (error) {
      await this.log(
        message.to,
        message.kind,
        'FAILED',
        null,
        errorMessage(error),
        message.stream,
        message.context,
      );
      throw error instanceof EmailSendError
        ? error
        : new EmailSendError(errorMessage(error), true);
    }
  }

  private async log(
    to: string,
    kind: string,
    status: 'SENT' | 'FAILED' | 'SUPPRESSED',
    providerMessageId: string | null,
    error: string | null,
    stream: string = 'transactional',
    context?: EmailMessage['context'],
  ): Promise<void> {
    try {
      await this.prisma.emailLog.create({
        data: {
          to_email: to,
          kind,
          stream,
          provider: this.provider?.name ?? 'none',
          provider_message_id: providerMessageId,
          status,
          error: error?.slice(0, 500) ?? null,
          consumer_id: context?.consumerId ?? null,
          campaign_id: context?.campaignId ?? null,
          recipient_id: context?.recipientId
            ? BigInt(context.recipientId)
            : null,
          automation_id: context?.automationId ?? null,
          automation_occurrence_id: context?.automationOccurrenceId
            ? BigInt(context.automationOccurrenceId)
            : null,
        },
      });
    } catch (logError) {
      // A failed log write must not fail (or double-send) the mail itself
      this.logger.warn(
        `Could not write the email log: ${errorMessage(logError)}`,
      );
    }
  }
}
