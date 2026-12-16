/**
 * The seam between business code and an SMS provider (docs/online-store/PLAN.md sections 20.2, 22.1 and 22.6). Business
 * code talks to SmsService; only the providers in ./providers know MiMSMS, so a second provider for failover is one more
 * class that implements `SmsProvider`.
 */

/** Who a message is from: a sender ID on our MiMSMS account. `masked` is a fact about the ID, never something a caller chooses. */
export interface SmsSender {
  id: string;
  masked: boolean;
}

/** `T` is the transactional route (OTP, invoice, order updates), `P` the promotional route (campaigns, DND respected) */
export type SmsTransactionType = 'T' | 'P';

export interface SmsSendRequest {
  /** The sender ID: a brand name (masked) or a number (non-masked) */
  senderId: string;
  transactionType: SmsTransactionType;
  /** `8801[3-9]XXXXXXXX` */
  to: string;
  message: string;
}

/** What the provider reports for one accepted recipient. `smsCount` is the number of segments billed, the truth for charging. */
export interface SmsAccepted {
  to: string;
  trackingId: string | null;
  smsCount: number;
  langType: string | null;
}

export interface SmsRejectedRecipient {
  to: string;
  error: string;
}

export interface SmsBatchResult {
  /** The provider's batch id; one id for the whole call */
  trxnId: string | null;
  accepted: SmsAccepted[];
  /** Recipients the provider refused inside an otherwise accepted call (bad number, blocked) */
  rejected: SmsRejectedRecipient[];
}

export interface SmsBalance {
  /** What we hold at the provider, in poisha */
  balancePoisha: number;
  /** When the balance expires, if the provider says */
  expiresAt: Date | null;
}

export type SmsDeliveryState =
  | 'DELIVERED'
  | 'UNDELIVERED'
  | 'PENDING'
  | 'UNKNOWN';

export interface SmsDeliveryReport {
  state: SmsDeliveryState;
  /** The provider's own wording */
  detail: string | null;
}

/**
 * `rejected`: the provider refused the request (invalid number, validation, bad credentials). Nothing was sent: release
 *   the reserved credit.
 * `transient`: the request certainly did not reach the provider's sending system (connection refused, 429). Safe to retry.
 * `unknown`: the request may or may not have been accepted (timeout, connection reset mid-call, 5xx). MiMSMS has no
 *   idempotency key, so retrying could send twice. The message is marked UNKNOWN and checked with the delivery report.
 */
export type SmsErrorKind = 'rejected' | 'transient' | 'unknown';

export class SmsSendError extends Error {
  constructor(
    message: string,
    readonly kind: SmsErrorKind,
  ) {
    super(message);
    this.name = 'SmsSendError';
  }
}

export interface SmsProvider {
  /** `mimsms` or `mock`; stored on the message */
  readonly name: string;
  /** One recipient, one call (`POST /SMS`). The only call transactional traffic uses. */
  sendOne(request: SmsSendRequest): Promise<SmsBatchResult>;
  /** Same text to many (`POST /SMS` with P, or `/OneToMany`), up to 1,000 numbers per call */
  sendOneToMany(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    to: string[];
    message: string;
  }): Promise<SmsBatchResult>;
  /** Personalised text per recipient (`POST /DSMS`), up to 1,000 per call */
  sendPersonalised(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    items: { to: string; message: string }[];
  }): Promise<SmsBatchResult>;
  /** Master balance at the provider (`POST /BalanceCheck`) */
  balance(): Promise<SmsBalance>;
  /** Delivery status of one message (`POST /DlrApi`); available about 5 minutes after sending */
  deliveryReport(to: string, trackingId: string): Promise<SmsDeliveryReport>;
}

/** Injection token of the active provider; `null` when SMS_PROVIDER=none */
export const SMS_PROVIDER = Symbol('SMS_PROVIDER');

/** The most recipients MiMSMS takes in one call */
export const SMS_MAX_BATCH = 1000;

/** The job data of `sms.transactional` and `sms.promotional` */
export interface SmsJobData extends Record<string, unknown> {
  message_id: string;
}
