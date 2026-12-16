import { Resend } from 'resend';
import { errorMessage } from '../../common/utils/error.util';
import {
  EmailMessage,
  EmailProvider,
  EmailSendError,
  ProviderSendResult,
} from '../email.types';

/** HTTP statuses after which the same request can succeed later: rate limit and server errors */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

/** Tag values on Resend may only hold ASCII letters, digits, `_` and `-` */
const tagValue = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Production adapter over the official `resend` package. The SDK does not throw: `emails.send` resolves to
 * `{ data, error }`, so this class turns `error` into an EmailSendError that says whether a retry can help.
 * The idempotency key becomes Resend's `Idempotency-Key` header, so a queue retry after a lost response cannot send the
 * same mail twice (Resend remembers keys for 24 hours).
 */
export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend';
  private readonly client: Resend;

  constructor(apiKey: string, client?: Resend) {
    this.client = client ?? new Resend(apiKey);
  }

  async send(
    message: EmailMessage & { from: string },
    options: { idempotencyKey?: string },
  ): Promise<ProviderSendResult> {
    let response: Awaited<ReturnType<Resend['emails']['send']>>;
    try {
      response = await this.client.emails.send(
        {
          from: message.from,
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
          replyTo: message.replyTo,
          headers: message.headers,
          tags: [
            { name: 'kind', value: tagValue(message.kind) },
            { name: 'stream', value: message.stream ?? 'transactional' },
          ],
        },
        options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : undefined,
      );
    } catch (error) {
      // The SDK itself threw: network failure or timeout. Worth another attempt.
      throw new EmailSendError(
        `Resend request failed: ${errorMessage(error)}`,
        true,
      );
    }
    if (response.error) {
      const status = response.error.statusCode ?? 0;
      throw new EmailSendError(
        `Resend refused the email (${response.error.name ?? 'error'}): ${response.error.message}`,
        status === 0 || RETRYABLE_STATUS.has(status),
      );
    }
    return { providerMessageId: response.data?.id ?? null };
  }
}
