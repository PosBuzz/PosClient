import { createHash } from 'node:crypto';
import { normalizeBdMobile } from '../../sms/sms-phone';

/**
 * The Conversions API request (https://developers.facebook.com/docs/marketing-api/conversions-api). Customer information
 * is normalised the way Meta asks and hashed with SHA-256 before it leaves; `fbp`, `fbc`, the IP address and the user
 * agent are the only fields Meta takes unhashed. The access token goes in the body, never in the address, so it cannot end
 * up in an access log.
 */
export const CAPI_TIMEOUT_MS = 10_000;

export const sha256 = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/** Meta's phone format: country code and number, digits only (`8801712345678`) */
export const metaPhone = (phone: string | null | undefined) =>
  phone ? normalizeBdMobile(phone) : null;

/** Lowercase, trimmed, no punctuation or spaces; letters of any script stay */
export const metaName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');

export interface PurchaseInput {
  eventId: string;
  eventTime: Date;
  sourceUrl: string | null;
  orderNumber: string;
  value: number;
  items: Array<{ variantId: number; qty: number; unitPrice: number }>;
  customer: {
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  clientIp: string | null;
  userAgent: string | null;
  fbp: string | null;
  fbc: string | null;
}

const hashed = (value: string | null | undefined) =>
  value ? [sha256(value)] : undefined;

export function purchaseEvent(input: PurchaseInput) {
  const words = (input.customer.name ?? '').trim().split(/\s+/);
  const first = metaName(words[0] ?? '');
  const last = metaName(words.length > 1 ? words[words.length - 1] : '');
  const userData = {
    ph: hashed(metaPhone(input.customer.phone)),
    em: hashed(input.customer.email?.trim().toLowerCase()),
    fn: hashed(first),
    ln: hashed(last),
    country: [sha256('bd')],
    client_ip_address: input.clientIp ?? undefined,
    client_user_agent: input.userAgent ?? undefined,
    fbp: input.fbp ?? undefined,
    fbc: input.fbc ?? undefined,
  };
  return {
    event_name: 'Purchase',
    event_time: Math.floor(input.eventTime.getTime() / 1000),
    event_id: input.eventId,
    action_source: 'website',
    event_source_url: input.sourceUrl ?? undefined,
    user_data: userData,
    custom_data: {
      currency: 'BDT',
      value: input.value,
      order_id: input.orderNumber,
      content_type: 'product',
      content_ids: input.items.map((item) => String(item.variantId)),
      contents: input.items.map((item) => ({
        id: String(item.variantId),
        quantity: item.qty,
        item_price: item.unitPrice,
      })),
      num_items: input.items.reduce((sum, item) => sum + item.qty, 0),
    },
  };
}

export type CapiResult =
  | { ok: true }
  | {
      ok: false;
      /** Worth trying again later: the network, a timeout, a limit or Meta's own fault */
      retryable: boolean;
      /** Short and safe to store and show: no token, no customer data */
      reason: string;
    };

/** Meta's error codes for "try again later": API unknown/service, and the rate limits */
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export async function sendToMeta(input: {
  baseUrl: string;
  pixelId: string;
  accessToken: string;
  testEventCode: string | null;
  events: unknown[];
}): Promise<CapiResult> {
  let status: number;
  let body: {
    events_received?: unknown;
    error?: { code?: unknown; is_transient?: unknown };
  } | null;
  try {
    const response = await fetch(
      `${input.baseUrl}/${encodeURIComponent(input.pixelId)}/events`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          data: input.events,
          ...(input.testEventCode
            ? { test_event_code: input.testEventCode }
            : {}),
          access_token: input.accessToken,
        }),
        // The token must not follow a redirect to another host
        redirect: 'error',
        signal: AbortSignal.timeout(CAPI_TIMEOUT_MS),
      },
    );
    status = response.status;
    body = (await response.json().catch(() => null)) as typeof body;
  } catch {
    return { ok: false, retryable: true, reason: 'Meta could not be reached.' };
  }
  if (status >= 200 && status < 300 && Number(body?.events_received) >= 1) {
    return { ok: true };
  }
  const code = Number(body?.error?.code);
  // Meta's own message is not kept: it can quote the request back
  const reason = Number.isFinite(code)
    ? code === 190
      ? 'Meta refused the access token (code 190).'
      : `Meta refused the event (code ${code}).`
    : `Meta answered ${status}.`;
  const retryable =
    status >= 500 ||
    status === 429 ||
    body?.error?.is_transient === true ||
    TRANSIENT_CODES.has(code) ||
    (status >= 200 && status < 300);
  return { ok: false, retryable, reason };
}
