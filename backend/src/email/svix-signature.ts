import { createHmac, timingSafeEqual } from 'crypto';

/** Webhooks older (or newer) than this many seconds are refused, which limits replay of a captured request */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export interface SvixHeaders {
  id?: string;
  timestamp?: string;
  signature?: string;
}

/**
 * Verifies a Svix-style webhook signature, the scheme Resend uses (https://resend.com/docs/webhooks/verify-webhooks-requests):
 * the signature is `v1,<base64 HMAC-SHA256>` of `<svix-id>.<svix-timestamp>.<raw body>` keyed with the base64-decoded
 * part of the `whsec_…` secret. A request may carry several space-separated signatures (during secret rotation); one
 * match is enough. It must be given the RAW request body: parsing and re-serialising JSON changes the bytes.
 *
 * Returns true only for a genuine, recent request. It never throws on bad input.
 */
export function verifySvixSignature(
  secret: string,
  rawBody: string | Buffer,
  headers: SvixHeaders,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !secret) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (key.length === 0) return false;
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(rawBody)
    .digest();
  return signature.split(' ').some((candidate) => {
    const [version, value] = candidate.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** Builds a valid signature header for tests and fixtures */
export function signSvix(
  secret: string,
  id: string,
  timestamp: number,
  rawBody: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const digest = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest('base64');
  return `v1,${digest}`;
}
