import { createHmac, timingSafeEqual } from 'node:crypto';

/** The signed host headers every call to the public store API carries (storefront-api.md section 1, D-088) */
export function signedHeaders(host: string, secret: string, nowMs: number = Date.now()): Record<string, string> {
  const timestamp = Math.floor(nowMs / 1000);
  return {
    'x-store-host': host,
    'x-store-timestamp': String(timestamp),
    'x-store-signature': createHmac('sha256', secret).update(`${timestamp}.${host}`).digest('hex'),
  };
}

/** Whether a call really comes from our API: the same signature the other way round, no older than five minutes */
export function verifySignedHost(headers: Headers, secret: string, nowMs: number = Date.now()): string | null {
  const host = headers.get('x-store-host') ?? '';
  const timestamp = headers.get('x-store-timestamp') ?? '';
  const signature = headers.get('x-store-signature') ?? '';
  if (!secret || !host || !/^[0-9]{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return null;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${host}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex')) ? host : null;
}
