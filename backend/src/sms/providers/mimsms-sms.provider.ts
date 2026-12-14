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
 * Field names are kept in this one file, with tolerant parsing (the API mixes casing and spellings, and .NET binds
 * request names case-insensitively). Verified against the real API: POST /SMS (`SenderName`, `TransactionType`,
 * `MobileNumber`, `CampaignId`, `Message`, credentials `UserName` and `Apikey`), /OneToMany (one `Message`, recipients as
 * `smsData: [{ MobNumber }]`), /DSMS (`smsData: [{ MobNumber, Message }]`, one text per recipient), /BalanceCheck
 * (`data[0].balance`, `data[0].expair_Date`) and /DlrApi (flat reply). Both batch calls answer 200 with `success_Data`
 * rows (`mobNumber`, `trackingId`, `sms_Count`, `lang_Type`) and an empty `error_Data` array. The older comma-joined
 * `MobileNumber` and `MessageParameters` shapes get HTTP 500 with an empty body (verified 2026-12-14).
 * Phone numbers must be `8801XXXXXXXXX`: the national `01XXXXXXXXX` form is refused with statusCode 206.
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
      SenderName: request.senderId,
      TransactionType: request.transactionType,
      MobileNumber: request.to,
      CampaignId: NO_CAMPAIGN,
      Message: request.message,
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
      SenderName: request.senderId,
      TransactionType: request.transactionType,
      CampaignId: NO_CAMPAIGN,
      Message: request.message,
      smsData: request.to.map((number) => ({ MobNumber: number })),
    });
  }

  async sendPersonalised(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    items: { to: string; message: string }[];
  }): Promise<SmsBatchResult> {
    this.assertBatch(request.items.length);
    return this.sendBatch('/DSMS', {
      SenderName: request.senderId,
      TransactionType: request.transactionType,
      CampaignId: NO_CAMPAIGN,
      smsData: request.items.map((item) => ({
        MobNumber: item.to,
        Message: item.message,
      })),
    });
  }

  async balance(): Promise<SmsBalance> {
    const body = await this.call('/BalanceCheck', {});
    // Real reply: { data: [{ balance: "42734.8", expair_Date: "22/02/2029" }] } (the field really is spelled `expair_Date`)
    const row = rows(pick(body, 'data'))[0] ?? body;
    const raw = pick(row, 'balance') ?? pick(body, 'balance', 'responseResult');
    const taka = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    if (!Number.isFinite(taka)) {
      throw new SmsSendError(
        'MiMSMS balance response had no number',
        'rejected',
      );
    }
    const expiry = text(
      pick(row, 'expair_Date', 'expiry_Date', 'expiryDate', 'expireDate'),
    );
    return {
      balancePoisha: Math.round(taka * 100),
      expiresAt: parseExpiry(expiry),
    };
  }

  async deliveryReport(
    to: string,
    trackingId: string,
  ): Promise<SmsDeliveryReport> {
    const body = await this.call('/DlrApi', {
      MobileNumber: to,
      TrackingId: trackingId,
    });
    // Real reply (verified): a FLAT body { statusCode, status: "Ok", trackingId, dlrCode: "4", operatorStatus:
    // "DELIVERY PENDING", mobileNumber }. The body's own `status` only says the call worked. Older shapes with the status
    // inside a success_Data/data row, or in `responseResult`, are still read. Only operatorStatus wording is mapped to a
    // state; the numeric dlrCode is kept in the detail for the record, and its other values are unverified.
    const first = rows(pick(body, 'success_Data', 'data'))[0];
    const source = first ?? body;
    const wording =
      text(pick(source, 'operatorStatus')) ??
      (first
        ? text(pick(first, 'status', 'dlrStatus', 'deliveryStatus'))
        : null) ??
      text(pick(body, 'responseResult'));
    const dlrCode = text(pick(source, 'dlrCode'));
    const detail =
      wording && dlrCode ? `${wording} (dlrCode ${dlrCode})` : wording;
    return { state: mapDeliveryState(wording), detail };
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
      // A successful call still carries one EMPTY error row (res_Code 200, error "", no number): that is not a rejection.
      // A refused number is named in `errorParm` (or `failedNumbers`).
      const to = text(
        pick(
          row,
          'mobileNumber',
          'mobNumber',
          'mobile',
          'errorParm',
          'failedNumbers',
        ),
      );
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
          UserName: this.options.userName,
          Apikey: this.options.apiKey,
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
    // A partly accepted batch (some numbers sent, some refused) must not be thrown away: the accepted ones are billed
    const partlyAccepted =
      status < 400 && hasAcceptedRow(pick(body, 'success_Data'));
    if (failed && !partlyAccepted) {
      const reason = failureReason(body) ?? `HTTP ${status}`;
      throw new SmsSendError(
        `MiMSMS refused the request: ${reason}`,
        'rejected',
      );
    }
    return body;
  }
}

/** `CampaignId` is only meaningful for promotional campaigns; the working call sends the string "null" */
const NO_CAMPAIGN = 'null';

function hasAcceptedRow(value: unknown): boolean {
  return rows(value).some((row) =>
    text(pick(row, 'mobileNumber', 'mobNumber', 'mobile')),
  );
}

/** Why MiMSMS refused: its own words, or the first field error of an ASP.NET validation reply (`errors: { SenderName: [..] }`) */
function failureReason(body: Json): string | null {
  const own = text(pick(body, 'responseResult', 'message', 'title'));
  if (own && !/^(failed?|error)$/i.test(own)) {
    const detail = fieldErrors(body);
    return detail && !own.includes(detail) ? `${own} (${detail})` : own;
  }
  const errorRow = rows(pick(body, 'error_Data'))
    .map((row) => text(pick(row, 'error')))
    .find((value) => value !== null);
  return errorRow ?? fieldErrors(body) ?? text(pick(body, 'status'));
}

function fieldErrors(body: Json): string | null {
  const errors = pick(body, 'errors');
  if (!isObject(errors)) return null;
  const first = Object.values(errors)
    .flat()
    .find((value) => typeof value === 'string' && value.trim());
  return typeof first === 'string' ? first.trim() : null;
}

/** MiMSMS writes the balance expiry as dd/mm/yyyy; the balance lasts through that day, Dhaka time (UTC+6) */
function parseExpiry(value: string | null): Date | null {
  if (!value) return null;
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (dmy) {
    const [day, month, year] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
    const date = new Date(Date.UTC(year, month - 1, day, 17, 59, 59));
    const real =
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day;
    return real ? date : null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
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
  // Pending wording wins over "deliver": the real status "DELIVERY PENDING" must never read as DELIVERED
  if (/pend|queue|submit|sent|process|wait/.test(value)) return 'PENDING';
  if (/deliver/.test(value)) return 'DELIVERED';
  return 'UNKNOWN';
}
