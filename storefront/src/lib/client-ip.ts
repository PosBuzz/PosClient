import { isIP } from 'node:net';

/**
 * The visitor's address as our own reverse proxy saw it, to send on as `X-Forwarded-For` (storefront-api.md section 1).
 * `header` names a header that proxy writes itself; a list is read from its end, which is what the proxy appended. With no
 * such header configured nothing is sent: a header the browser can set is never forwarded.
 */
export function clientIp(headers: Headers, header: string | null): string | null {
  if (!header) return null;
  const last = headers.get(header)?.split(',').at(-1)?.trim();
  return last && isIP(last) ? last : null;
}
