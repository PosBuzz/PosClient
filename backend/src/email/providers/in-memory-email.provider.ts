import {
  EmailMessage,
  EmailProvider,
  ProviderSendResult,
} from '../email.types';

export type SentEmail = EmailMessage & { from: string; id: string };

/**
 * A provider that keeps mail in an array. It is the test fake of docs/online-store/PLAN.md section 27.2, and it lives in
 * src (not test/) so unit tests, integration tests and the e2e harness share one implementation. It is never chosen by
 * EMAIL_PROVIDER; tests inject it with `overrideProvider(EMAIL_PROVIDER)`.
 */
export class InMemoryEmailProvider implements EmailProvider {
  readonly name = 'memory';
  readonly sent: SentEmail[] = [];
  /** Set to make the next sends fail, then clear it */
  failWith?: Error;

  send(
    message: EmailMessage & { from: string },
    options: { idempotencyKey?: string } = {},
  ): Promise<ProviderSendResult> {
    if (this.failWith) return Promise.reject(this.failWith);
    const existing = options.idempotencyKey
      ? this.sent.find((mail) => mail.id === `mem_${options.idempotencyKey}`)
      : undefined;
    if (existing) return Promise.resolve({ providerMessageId: existing.id });
    const id = options.idempotencyKey
      ? `mem_${options.idempotencyKey}`
      : `mem_${this.sent.length + 1}`;
    this.sent.push({ ...message, id });
    return Promise.resolve({ providerMessageId: id });
  }

  /** The newest mail to `to` (case-insensitive) */
  lastTo(to: string): SentEmail | undefined {
    return [...this.sent]
      .reverse()
      .find((mail) => mail.to.toLowerCase() === to.toLowerCase());
  }

  /** The newest 6-digit code in a mail to `to`, or undefined */
  lastCodeTo(to: string): string | undefined {
    return /\b(\d{6})\b/.exec(this.lastTo(to)?.text ?? '')?.[1];
  }

  reset(): void {
    this.sent.length = 0;
    this.failWith = undefined;
  }
}
