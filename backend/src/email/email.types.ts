/**
 * The seam between business code and a mail provider (docs/online-store/PLAN.md section 21.1). Business code builds an
 * EmailMessage and hands it to EmailService; only the providers in ./providers know Resend, SMTP or anything else, so
 * adding SES later touches no caller.
 */

/** `transactional` mail (codes, invoices, order updates) and `campaign` mail use separate streams on purpose: a spam
 *  complaint about a campaign must never affect the delivery of a sign-in code. Step 2 only sends transactional mail. */
export type EmailStream = 'transactional' | 'campaign';

export interface EmailMessage {
  /** One recipient. Mail with several recipients is not needed yet and would complicate suppression. */
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Overrides EMAIL_FROM, for example a shop name as the display name with the system address */
  from?: string;
  /** Shop mail to customers uses the shop's own address here */
  replyTo?: string;
  /** What the mail is, for the send log and provider tags, for example `login-code`. Letters, digits, `-` and `_` only. */
  kind: string;
  stream?: EmailStream;
  /** Extra headers, for example List-Unsubscribe on campaign mail */
  headers?: Record<string, string>;
  /** Who the mail is for, kept on the send log so a campaign's delivery, bounce and complaint results can be counted (D-112). Plain JSON: it travels through the queue. */
  context?: {
    consumerId?: number;
    campaignId?: number;
    /** `campaign_recipients.id` as text (a BigInt does not survive JSON) */
    recipientId?: string;
    /** Automation mail (D-132): the automation and `automation_occurrences.id` as text */
    automationId?: number;
    automationOccurrenceId?: string;
  };
}

export interface ProviderSendResult {
  /** The provider's id for the message, matched later by webhook events */
  providerMessageId: string | null;
}

/** Thrown by a provider. `retryable` tells the queue whether another attempt can help (timeouts, 429, 5xx) or not (bad
 *  address, rejected sender, invalid API key). */
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}

export interface EmailProvider {
  /** `resend`, `smtp` or `memory`; stored on the send log */
  readonly name: string;
  send(
    message: EmailMessage & { from: string },
    options: { idempotencyKey?: string },
  ): Promise<ProviderSendResult>;
}

/** Injection token of the active provider; `null` when EMAIL_PROVIDER=none */
export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

export type SendOutcome =
  /** Handed to the provider */
  | { status: 'sent'; providerMessageId: string | null }
  /** Added to the `email.transactional` queue; the worker sends it */
  | { status: 'queued' }
  /** Refused: the address is on the suppression list */
  | { status: 'suppressed' }
  /** Refused: no provider is configured (EMAIL_PROVIDER=none) */
  | { status: 'no_provider' };

/** The job data of `email.transactional` */
export interface EmailJobData extends Record<string, unknown> {
  message: EmailMessage;
  idempotency_key: string;
}
