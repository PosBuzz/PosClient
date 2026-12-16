import { createVerify, X509Certificate } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';

/**
 * bKash's instant payment notification is Amazon SNS (https://developer.bka.sh/page/instant-payment-notification.md): a
 * text/plain JSON envelope, signed by Amazon, with the transaction nested in `Message`. The signature proves the message
 * came through SNS, not that bKash wrote it (any AWS account can publish), so a notice stays a hint: bKash is always asked.
 */
export interface SnsEnvelope {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Timestamp: string;
  Signature: string;
  SignatureVersion: '1' | '2';
  SigningCertURL: string;
  Message: unknown;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

/**
 * Only real SNS endpoints, one region each. A looser pattern would let `sns.s3.amazonaws.com` through, which is a storage
 * bucket anyone could own, and the addresses we fetch come out of the request.
 */
const SNS_HOST =
  /^sns\.(af|ap|ca|eu|il|me|mx|sa|us)(-gov)?-(north|south|east|west|central|northeast|northwest|southeast|southwest)-\d\.amazonaws\.com$/;
const CERT_PATH = /^\/SimpleNotificationService-[A-Za-z0-9]+\.pem$/;
const TYPES = [
  'Notification',
  'SubscriptionConfirmation',
  'UnsubscribeConfirmation',
];
const MAX_ANSWER = 64 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
const CERTS_KEPT = 10;

/** The URL when it is an https address on a genuine SNS host that is safe to fetch for this purpose, otherwise null */
export function snsUrl(
  value: unknown,
  purpose: 'certificate' | 'subscribe',
): URL | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    !SNS_HOST.test(url.hostname)
  ) {
    return null;
  }
  if (purpose === 'certificate') {
    return CERT_PATH.test(url.pathname) && url.search === '' ? url : null;
  }
  return url.pathname === '/' &&
    url.searchParams.get('Action') === 'ConfirmSubscription'
    ? url
    : null;
}

const record = (value: unknown): Record<string, unknown> | null => {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
};

/** The envelope of a posted body (text or already parsed), or null when it is not an SNS message */
export function parseSns(body: unknown): SnsEnvelope | null {
  const data = record(body);
  if (!data || !TYPES.includes(data.Type as string)) return null;
  const text = [
    'MessageId',
    'TopicArn',
    'Timestamp',
    'Signature',
    'SigningCertURL',
  ];
  if (text.some((key) => typeof data[key] !== 'string')) return null;
  if (data.Message === undefined || data.Message === null) return null;
  const version = String(data.SignatureVersion);
  if (version !== '1' && version !== '2') return null;
  return {
    ...(data as unknown as SnsEnvelope),
    SignatureVersion: version,
  };
}

/** The text Amazon signs: each present field's name and value, one per line, in this order */
export function stringToSign(envelope: SnsEnvelope): string {
  const keys: Array<keyof SnsEnvelope> =
    envelope.Type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : [
          'Message',
          'MessageId',
          'SubscribeURL',
          'Timestamp',
          'Token',
          'TopicArn',
          'Type',
        ];
  return keys
    .filter((key) => envelope[key] !== undefined && envelope[key] !== null)
    .map((key) => {
      const value = envelope[key];
      // SNS sends `Message` as a string; bKash's documentation also shows it as an object
      return `${key}\n${typeof value === 'string' ? value : JSON.stringify(value)}\n`;
    })
    .join('');
}

/** The payment fields of a notification; the payer's number and the organisation names are deliberately left behind */
export function transactionOf(
  envelope: SnsEnvelope,
): Record<string, string> | null {
  const message = record(envelope.Message);
  if (!message) return null;
  const out: Record<string, string> = {};
  for (const key of [
    'merchantInvoiceNumber',
    'trxID',
    'transactionStatus',
    'transactionType',
    'amount',
    'currency',
    'dateTime',
  ]) {
    const value = message[key];
    if (typeof value === 'string' || typeof value === 'number') {
      out[key] = String(value).slice(0, 100);
    }
  }
  return out;
}

/** The one outbound call the notice handling makes: a GET that follows no redirect, so a checked address stays checked */
@Injectable()
export class SnsHttp {
  async get(url: URL): Promise<{ status: number; text: string }> {
    const response = await fetch(url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, text: text.slice(0, MAX_ANSWER) };
  }
}

@Injectable()
export class BkashSnsService {
  private readonly logger = new Logger(BkashSnsService.name);
  private readonly certificates = new Map<string, X509Certificate>();

  constructor(private readonly http: SnsHttp) {}

  /** Whether Amazon signed this message, with a certificate fetched from an SNS host */
  async verify(envelope: SnsEnvelope): Promise<boolean> {
    const url = snsUrl(envelope.SigningCertURL, 'certificate');
    if (!url) return false;
    try {
      const certificate = await this.certificate(url);
      if (!certificate) return false;
      const now = Date.now();
      if (
        now < Date.parse(certificate.validFrom) ||
        now > Date.parse(certificate.validTo)
      ) {
        return false;
      }
      return createVerify(
        envelope.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1',
      )
        .update(stringToSign(envelope), 'utf8')
        .verify(certificate.publicKey, envelope.Signature, 'base64');
    } catch (error) {
      this.logger.warn(`SNS signature check failed: ${(error as Error).name}`);
      return false;
    }
  }

  /** Confirms the subscription by visiting the address Amazon sent; call only for a verified message */
  async confirm(envelope: SnsEnvelope): Promise<boolean> {
    const url = snsUrl(envelope.SubscribeURL, 'subscribe');
    if (!url) return false;
    try {
      const answer = await this.http.get(url);
      return answer.status >= 200 && answer.status < 300;
    } catch (error) {
      this.logger.warn(
        `SNS subscription confirmation failed: ${(error as Error).name}`,
      );
      return false;
    }
  }

  private async certificate(url: URL): Promise<X509Certificate | null> {
    const kept = this.certificates.get(url.href);
    if (kept) return kept;
    const answer = await this.http.get(url);
    if (answer.status !== 200) return null;
    const certificate = new X509Certificate(answer.text);
    if (this.certificates.size >= CERTS_KEPT) this.certificates.clear();
    this.certificates.set(url.href, certificate);
    return certificate;
  }
}
