import { CapturedMessageStore } from '../../capture/captured-message.store';
import {
  EmailMessage,
  EmailProvider,
  ProviderSendResult,
} from '../email.types';

/**
 * The staging mail provider (EMAIL_PROVIDER=capture, D-140). It sends nothing: the whole mail (subject, text, html, headers,
 * From, Reply-To, the shop it is for) is written to `captured_messages` for the super-admin "Message preview" page, and the
 * send counts as a success, so the send log, the monthly email allowance and every flow behave as they do with Resend.
 * The same idempotency key gives the same id and is stored once, as a provider would treat a retry.
 */
export class CaptureEmailProvider implements EmailProvider {
  readonly name = 'capture';
  private counter = 0;
  private readonly runId = Date.now().toString(36);
  private readonly seen = new Set<string>();

  constructor(private readonly store: CapturedMessageStore) {}

  async send(
    message: EmailMessage & { from: string },
    options: { idempotencyKey?: string } = {},
  ): Promise<ProviderSendResult> {
    const id = options.idempotencyKey
      ? `cap_${options.idempotencyKey}`
      : `cap_${this.runId}_${++this.counter}`;
    if (this.seen.has(id)) return { providerMessageId: id };
    await this.store.record({
      channel: 'EMAIL',
      recipient: message.to,
      subject: message.subject,
      bodyText: message.text,
      bodyHtml: message.html,
      fromAddress: message.from,
      replyTo: message.replyTo ?? null,
      kind: message.kind,
      stream: message.stream ?? 'transactional',
      consumerId: message.context?.consumerId ?? null,
      providerMessageId: id,
      headers: message.headers ?? null,
    });
    this.seen.add(id);
    if (this.seen.size > 10_000) this.seen.clear();
    return { providerMessageId: id };
  }
}
