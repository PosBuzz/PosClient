import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Hostnames and the signature that makes the public API trust a host (docs/online-store/PLAN.md section 4.4).
 * Everything here is pure: no database, no config, so the rules can be tested exhaustively.
 */

/** A host label: letters, digits and hyphens, not starting or ending with a hyphen, 1 to 63 characters */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** How far a signed request's clock may differ from ours (replay window) */
export const STORE_SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * The canonical form of a host as the storefront sees it: lowercased, port and trailing dot removed. Returns null for
 * anything that cannot be a real hostname (empty, an address with a path, an IP address is allowed only as `localhost`
 * style names, labels that are too long or have bad characters).
 */
export function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  // `name:port` (a bracketed IPv6 literal is never a shop address)
  const colon = host.lastIndexOf(':');
  if (colon !== -1) {
    const port = host.slice(colon + 1);
    if (!/^[0-9]{1,5}$/.test(port)) return null;
    host = host.slice(0, colon);
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.length === 0 || host.length > 253) return null;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL.test(label))) return null;
  // A bare IPv4 address is not a shop address
  if (labels.length === 4 && labels.every((label) => /^[0-9]+$/.test(label))) {
    return null;
  }
  return host;
}

/** The free address of a shop: `<pos subdomain>.<base domain>` */
export function subdomainHostname(
  subdomain: string,
  baseDomain: string,
): string | null {
  return normalizeHost(`${subdomain}.${baseDomain}`);
}

const signingInput = (host: string, timestamp: number) =>
  `${timestamp}.${host}`;

/** HMAC-SHA256 (hex) over `<unix seconds>.<host>`; what the storefront sends in `X-Store-Signature` */
export function signStoreHost(
  host: string,
  timestamp: number,
  secret: string,
): string {
  return createHmac('sha256', secret)
    .update(signingInput(host, timestamp))
    .digest('hex');
}

export type StoreSignatureCheck =
  | { valid: true; host: string }
  | { valid: false };

/**
 * Whether `host` was signed with `secret` at `timestamp` (unix seconds, as a header string) within the tolerance of
 * `nowSeconds`. A host that is not canonical is refused, so the signature always covers the exact string we look up.
 */
export function verifyStoreSignature(
  input: {
    host: unknown;
    timestamp: unknown;
    signature: unknown;
  },
  secret: string,
  nowSeconds: number,
): StoreSignatureCheck {
  const invalid: StoreSignatureCheck = { valid: false };
  const host = normalizeHost(input.host);
  if (
    host === null ||
    host !== input.host ||
    typeof input.timestamp !== 'string' ||
    !/^[0-9]{1,12}$/.test(input.timestamp) ||
    typeof input.signature !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.signature)
  ) {
    return invalid;
  }
  const timestamp = Number(input.timestamp);
  if (Math.abs(nowSeconds - timestamp) > STORE_SIGNATURE_TOLERANCE_SECONDS) {
    return invalid;
  }
  const expected = Buffer.from(signStoreHost(host, timestamp, secret), 'hex');
  const given = Buffer.from(input.signature, 'hex');
  return timingSafeEqual(expected, given) ? { valid: true, host } : invalid;
}
