import { PaymentGatewayId, PaymentMode } from '@prisma/client';

/** What a gateway's own answer says about a payment, after our server asked it directly */
export type PayStatus = 'PAID' | 'PENDING' | 'FAILED' | 'CANCELLED';

export interface FieldSpec {
  name: string;
  label: string;
  /** `text` is an identifier the screen may show again; `secret` is write-only; `pem` is a multi-line key (write-only) */
  kind: 'text' | 'secret' | 'pem';
  help?: string;
}

export type Credentials = Record<string, string>;

/** A gateway answered, but not with what the contract promises, or refused: the message is plain words, never the answer */
export class GatewayError extends Error {
  constructor(
    message: string,
    /** True when asking again later can work (timeout, rate limit, a gateway outage) */
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** The one outbound HTTP seam; adapters never call `fetch` themselves, so tests and mocks replace it in one place */
export interface GatewayHttp {
  request(input: {
    method: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    /** Sent as application/x-www-form-urlencoded */
    form?: Record<string, string>;
    /** Sent as JSON */
    json?: unknown;
    query?: Record<string, string>;
    /** Wait for the answer this long (default 10 s; bKash needs 30 s) */
    timeoutMs?: number;
  }): Promise<{ status: number; body: Record<string, unknown> }>;
}

/** Hands an adapter a valid access token (bKash): cached per shop and mode, refreshed under a lock */
export interface TokenSource {
  token(
    request: (
      kind: 'grant' | 'refresh',
      refreshToken: string | null,
    ) => Promise<{
      token: string;
      refresh: string | null;
      expiresInSeconds: number;
    }>,
  ): Promise<string>;
  /** Forget the cached token (the gateway said it is no longer good) */
  invalidate(): Promise<void>;
}

export interface GatewayContext {
  consumerId: number;
  gateway: PaymentGatewayId;
  mode: PaymentMode;
  credentials: Credentials;
  baseUrl: string;
  http: GatewayHttp;
  tokens: TokenSource;
}

export interface AttemptView {
  id: string;
  /** The amount we asked for, two decimals ("1380.00") */
  amount: string;
  gatewayRef: string | null;
  gatewayTxnId: string | null;
}

export interface InitiateInput {
  attemptId: string;
  amount: string;
  /** Where the customer's browser comes back to (our storefront) */
  returnUrl: string;
  /** Where the gateway may call us (SSLCommerz sends it per request) */
  ipnUrl: string;
  /** The customer's address when known (ShurjoPay asks for it); an adapter falls back to a fixed value */
  clientIp?: string;
  customer: {
    name: string;
    phone: string;
    email: string | null;
    address: string;
    district: string | null;
  };
  orderNumber: string;
}

export interface VerifyResult {
  status: PayStatus;
  /** What the gateway says was paid, two decimals */
  amount?: string;
  gatewayTxnId?: string;
  gatewayRef?: string;
  /** False when the gateway's answer names another transaction than ours */
  matchesOrder: boolean;
  /** A plain reason when the payment did not go through */
  message?: string;
  /** Set on a payment that is paid but that the gateway flags (SSLCommerz "Success with risk"): shown to staff */
  riskNote?: string;
  /** The answer with secrets removed, kept for support */
  raw: Record<string, unknown>;
  /**
   * With CANCELLED: only the browser said so, the gateway's own record still reads unpaid and the customer can still pay on
   * the same page. The customer is told it was cancelled, but the attempt stays open so a later payment is recorded.
   */
  provisional?: boolean;
}

export interface RefundInput {
  attempt: AttemptView;
  amount: string;
  reason: string;
  /** Our id for this refund, so a retry is not a second refund */
  refundKey: string;
  /** The gateway ids of this payment's earlier refunds: an answer that names one of them is not a new refund */
  earlierRefundIds?: string[];
}

export interface RefundStatusInput {
  attempt: AttemptView;
  refundId: string | null;
  /** What this refund was for, in the same format as `RefundInput.amount` */
  amount: string;
  /** When we sent it (ms): a record from before this is not ours */
  requestedAt: number;
  /** The gateway ids of the payment's other refunds: a record that names one of them is not this refund */
  earlierRefundIds?: string[];
}

/** The gateway names as written in URLs and requests */
export const GATEWAY_SLUGS = [
  'sslcommerz',
  'bkash',
  'aamarpay',
  'shurjopay',
  'portwallet',
  'eps',
  'paystation',
] as const;
export type GatewaySlug = (typeof GATEWAY_SLUGS)[number];

export interface PaymentGatewayAdapter {
  id: GatewaySlug;
  prismaId: PaymentGatewayId;
  label: string;
  requiredFields: FieldSpec[];
  /** What the settings screen shows for the IPN URL: per request (nothing to paste), on the panel, or ask support */
  webhookSetup: 'none' | 'per-request' | 'panel' | 'ask-support';
  testCredentials(
    ctx: GatewayContext,
  ): Promise<{ ok: boolean; message: string }>;
  initiatePayment(
    ctx: GatewayContext,
    input: InitiateInput,
  ): Promise<{ redirectUrl: string; gatewayRef: string }>;
  /** Reads what the customer's browser or the IPN carried. Never trusted: it only tells us what to ask the gateway. */
  handleCallback(params: Record<string, unknown>): {
    tranId?: string;
    gatewayRef?: string;
    hint: PayStatus;
  };
  verify(
    ctx: GatewayContext,
    attempt: AttemptView,
    hint?: { status: PayStatus; gatewayRef?: string },
  ): Promise<VerifyResult>;
  refund?(
    ctx: GatewayContext,
    input: RefundInput,
  ): Promise<{
    ok: boolean;
    refundId?: string;
    pending?: boolean;
    message?: string;
  }>;
  /**
   * Asks a gateway that finishes refunds later (SSLCommerz) or whose answer was lost (bKash) whether a pending refund is
   * done. `refundId` is null for a refund sent without an answer; only an adapter with `refundStatusByPayment` is asked then.
   */
  refundStatus?(
    ctx: GatewayContext,
    input: RefundStatusInput,
  ): Promise<{
    state: 'DONE' | 'PENDING' | 'FAILED';
    message?: string;
    /** The gateway's id of the refund that was found, to be kept so no other refund is matched to it */
    refundId?: string;
  }>;
  /** The gateway lists a payment's refunds instead of answering for one refund id (bKash) */
  refundStatusByPayment?: true;
}

/** "1380" and "1380.00" and 1380 are the same amount; money is compared in poisha */
export function poisha(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,4})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export const twoDecimals = (value: number | string) => Number(value).toFixed(2);

/** A gateway field as plain text: strings and numbers only, anything else is empty */
export const text = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
