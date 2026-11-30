import { errorMessage } from '../../common/utils/error.util';
import {
  SMS_MAX_BATCH,
  SmsAccepted,
  SmsBalance,
  SmsBatchResult,
  SmsDeliveryReport,
  SmsDeliveryState,
  SmsProvider,
  SmsRejectedRecipient,
  SmsSendError,
  SmsSendRequest,
  SmsTransactionType,
} from '../sms.types';

export type FetchLike = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface MimsmsOptions {
  /** For example `https://api.mimsms.com/api/V2` (no trailing slash needed) */
  baseUrl: string;
  userName: string;
  apiKey: string;
  timeoutMs: number;
  fetch?: FetchLike;
}

type Json = Record<string, unknown>;

/** Network error codes that prove the request never reached the provider (nothing was accepted) */
const NEVER_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim()
    ? value.trim()
    : typeof value === 'number'
      ? String(value)
      : null;

/** First present key, case-insensitive, because MiMSMS mixes `sms_Count`, `smsCount` and `SMS_Count` */
function pick(source: Json, ...names: string[]): unknown {
  const wanted = names.map((name) => name.toLowerCase());
  for (const key of Object.keys(source)) {
    if (wanted.includes(key.toLowerCase())) return source[key];
  }
  return undefined;
}

/**
 * `success_Data` and `error_Data` come back as an array, as one object, or wrapped one level deeper
 * (`{ success_Data: { success_Data: [...] } }`): the "nested success_Data quirk" of PLAN section 27.2.
 */
function rows(value: unknown, depth = 0): Json[] {
  if (Array.isArray(value)) return value.filter(isObject);
  if (!isObject(value) || depth > 3) return [];
  const inner = pick(value, 'success_Data', 'error_Data', 'data');
  if (inner !== undefined) return rows(inner, depth + 1);
  return [value];
}

/**
 * MiMSMS API v2 over plain HTTPS (PLAN section 22.1). There is no Node SDK. Authentication is `userName` + `apiKey` in
 * the JSON body, and our server IP must be whitelisted in the MiMSMS panel.
 *
 * MiMSMS has no idempotency key, so this class never retries on its own. What each failure means:
 * - the request did not leave this machine (connection refused, DNS failure): `transient`, safe to retry;
 * - HTTP 429: not processed, `transient`;
 * - another 4xx, or an application error in the body (`statusCode` not 200): `rejected`, nothing was sent;
 * - a timeout, a connection reset after sending, or a 5xx: `unknown`, because the message may have been accepted.
 *
 * The exact field names are taken from the plan's description of the API and kept in this one file, with tolerant parsing,
 * so the first call against a real account can adjust them without touching any caller.
 */
export class MimsmsSmsProvider implements SmsProvider {
  readonly name = 'mimsms';
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;

  constructor(private readonly options: MimsmsOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? globalThis.fetch;
  }

  sendOne(request: SmsSendRequest): Promise<SmsBatchResult> {
    return this.sendBatch('/SMS', {
      senderId: request.senderId,
      transactionType: request.transactionType,
      mobileNumber: request.to,
      message: request.message,
    });
  }

  async sendOneToMany(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    to: string[];
    message: string;
  }): Promise<SmsBatchResult> {
    this.assertBatch(request.to.length);
    return this.sendBatch('/OneToMany', {
      senderId: request.senderId,
      transactionType: request.transactionType,
      mobileNumber: request.to.join(','),
      message: request.message,
    });
  }

  async sendPersonalised(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    items: { to: string; message: string }[];
  }): Promise<SmsBatchResult> {
    this.assertBatch(request.items.length);
    return this.sendBatch('/DSMS', {
      senderId: request.senderId,
      transactionType: request.transactionType,
      messageParameters: request.items.map((item) => ({
        mobNumber: item.to,
        message: item.message,
      })),
    });
  }

  async balance(): Promise<SmsBalance> {
    const body = await this.call('/BalanceCheck', {});
    const raw = pick(body, 'balance', 'responseResult');
    const taka = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    if (!Number.isFinite(taka)) {
      throw new SmsSendError(
        'MiMSMS balance response had no number',
        'rejected',
      );
    }
    const expiry = text(pick(body, 'expiryDate', 'expireDate', 'expiry'));
    const parsed = expiry ? new Date(expiry) : null;
    return {
      balancePoisha: Math.round(taka * 100),
      expiresAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
    };
  }

  async deliveryReport(
    to: string,
    trackingId: string,
  ): Promise<SmsDeliveryReport> {
    const body = await this.call('/DlrApi', {
      mobileNumber: to,
      trackingId,
    });
    // The body's own `status` says the call worked; the delivery status is inside the row, or in `responseResult`
    const first = rows(pick(body, 'success_Data', 'data'))[0];
    const detail =
      (first
        ? text(pick(first, 'status', 'dlrStatus', 'deliveryStatus'))
        : null) ?? text(pick(body, 'responseResult'));
    return { state: mapDeliveryState(detail), detail };
  }

  private assertBatch(size: number): void {
    if (size < 1 || size > SMS_MAX_BATCH) {
      throw new SmsSendError(
        `MiMSMS takes 1 to ${SMS_MAX_BATCH} recipients per call, got ${size}`,
        'rejected',
      );
    }
  }

  private async sendBatch(
    path: string,
    payload: Json,
  ): Promise<SmsBatchResult> {
    const body = await this.call(path, payload);
    const accepted: SmsAccepted[] = rows(pick(body, 'success_Data')).flatMap(
      (row) => {
        const to = text(pick(row, 'mobileNumber', 'mobNumber', 'mobile'));
        if (!to) return [];
        const count = Number(pick(row, 'sms_Count', 'smsCount'));
        return [
          {
            to,
            trackingId: text(pick(row, 'trackingId', 'tracking_Id')),
            smsCount: Number.isFinite(count) && count > 0 ? count : 1,
            langType: text(pick(row, 'lang_Type', 'langType')),
          },
        ];
      },
    );
    const rejected: SmsRejectedRecipient[] = rows(
      pick(body, 'error_Data'),
    ).flatMap((row) => {
      const to = text(pick(row, 'mobileNumber', 'mobNumber', 'mobile'));
      return to
        ? [
            {
              to,
              error:
                text(pick(row, 'error', 'message', 'responseResult')) ??
                'Refused by MiMSMS',
            },
          ]
        : [];
    });
    if (!accepted.length && !rejected.length) {
      throw new SmsSendError(
        'MiMSMS accepted the call but returned no recipient result',
        'unknown',
      );
    }
    return { trxnId: text(pick(body, 'trxnId', 'trxnID')), accepted, rejected };
  }

  /** One POST. Returns the parsed body of a successful call; throws SmsSendError otherwise. */
  private async call(path: string, payload: Json): Promise<Json> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    let status: number;
    let raw: string;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userName: this.options.userName,
          apiKey: this.options.apiKey,
          ...payload,
        }),
        signal: controller.signal,
      });
      status = response.status;
      raw = await response.text();
    } catch (error) {
      throw networkError(error, controller.signal.aborted);
    } finally {
      clearTimeout(timer);
    }
    if (status === 429) {
      throw new SmsSendError('MiMSMS rate limit (HTTP 429)', 'transient');
    }
    if (status >= 500) {
      throw new SmsSendError(`MiMSMS server error (HTTP ${status})`, 'unknown');
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new SmsSendError(
        `MiMSMS returned a non-JSON answer (HTTP ${status})`,
        status >= 400 ? 'rejected' : 'unknown',
      );
    }
    if (!isObject(body)) {
      throw new SmsSendError('MiMSMS returned an unexpected answer', 'unknown');
    }
    const code = text(pick(body, 'statusCode', 'status_Code'));
    const failed = status >= 400 || (code !== null && code !== '200');
    if (failed) {
      const reason =
        text(pick(body, 'responseResult', 'message', 'status')) ??
        `HTTP ${status}`;
      throw new SmsSendError(
        `MiMSMS refused the request: ${reason}`,
        'rejected',
      );
    }
    return body;
  }
}

function networkError(error: unknown, timedOut: boolean): SmsSendError {
  if (timedOut) {
    return new SmsSendError('MiMSMS did not answer in time', 'unknown');
  }
  const code =
    (error as { code?: string; cause?: { code?: string } })?.code ??
    (error as { cause?: { code?: string } })?.cause?.code;
  if (code && NEVER_SENT_CODES.has(code)) {
    return new SmsSendError(`Could not reach MiMSMS (${code})`, 'transient');
  }
  return new SmsSendError(
    `MiMSMS call failed after it was sent: ${errorMessage(error)}`,
    'unknown',
  );
}

export function mapDeliveryState(status: string | null): SmsDeliveryState {
  const value = (status ?? '').toLowerCase();
  if (!value) return 'UNKNOWN';
  if (/undeliver|fail|reject|expired|block|invalid/.test(value)) {
    return 'UNDELIVERED';
  }
  if (/deliver/.test(value)) return 'DELIVERED';
  if (/pend|queue|submit|sent|process|wait/.test(value)) return 'PENDING';
  return 'UNKNOWN';
}
