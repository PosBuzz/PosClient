import { createHmac } from 'node:crypto';

/** The signed host headers every call to the public store API carries (storefront-api.md section 1, D-088) */
export function signedHeaders(host: string, secret: string, nowMs: number = Date.now()): Record<string, string> {
  const timestamp = Math.floor(nowMs / 1000);
  return {
    'x-store-host': host,
    'x-store-timestamp': String(timestamp),
    'x-store-signature': createHmac('sha256', secret).update(`${timestamp}.${host}`).digest('hex'),
  };
}
