import { env } from './env';
import { signedHeaders } from './sign';

/** The one place that talks to the public store API. Server-side only: no browser ever calls it (storefront-api.md 1). */
export class StoreApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Store API answered ${status}`);
    this.name = 'StoreApiError';
  }
}

const BASE = '/api/v1/public/store';
const TIMEOUT_MS = 8000;

export async function storeFetch(
  host: string,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; clientIp?: string | null; origin?: string | null; userAgent?: string | null } = {},
): Promise<{ status: number; body: unknown; retryAfter: string | null }> {
  const { apiUrl, secret } = env();
  const headers: Record<string, string> = { accept: 'application/json', ...signedHeaders(host, secret) };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.clientIp) headers['x-forwarded-for'] = init.clientIp;
  // The address the customer is on, so the gateway sends them back to it; the API accepts it only for the signed host
  if (init.origin) headers['x-store-origin'] = init.origin;
  // The visitor's browser, for the shop's server-side ad events (sent only when the visitor accepted them)
  if (init.userAgent) headers['x-visitor-user-agent'] = init.userAgent.slice(0, 500);
  const response = await fetch(`${apiUrl}${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
}
