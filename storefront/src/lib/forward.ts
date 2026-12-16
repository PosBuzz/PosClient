import { clientIp } from './client-ip';
import { env } from './env';
import { GENERIC_ERROR, publicMessage } from './errors';
import { parseHost } from './host';
import type { Parsed } from './requests';
import { storeFetch } from './store-fetch';

/**
 * A browser call passed on to the store API for the shop of the request's own host. Same-origin JSON only; the answer is
 * the API's on success and `{ message }` in plain words otherwise.
 */
const MAX_BODY = 8 * 1024;

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

const refuse = (status: number, message: string, headers?: Record<string, string>) => answer(status, { message }, headers);

function sameOrigin(request: Request, host: string): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true; // not sent by a browser; nothing here relies on cookies
  try {
    return new URL(origin).hostname === host;
  } catch {
    return false;
  }
}

export async function forwardPost<T>(
  request: Request,
  options: {
    path: '/quote' | '/orders' | '/payments/start';
    parse: (body: unknown) => Parsed<T>;
    /** Whether a 2xx body is really what the contract promises */
    accept: (body: unknown) => boolean;
    fallback?: string;
  },
): Promise<Response> {
  const fallback = options.fallback ?? GENERIC_ERROR;
  const visitor = parseHost(request.headers.get('host'));
  if (!visitor) return refuse(404, 'Shop not found.');
  if (!sameOrigin(request, visitor.host)) return refuse(403, 'Please reload the page and try again.');
  if (!request.headers.get('content-type')?.startsWith('application/json')) return refuse(415, 'Please reload the page and try again.');

  const raw = await request.text();
  if (raw.length > MAX_BODY) return refuse(413, 'That request is too large.');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return refuse(400, 'Please reload the page and try again.');
  }
  const parsed = options.parse(json);
  if (!parsed.ok) return refuse(400, parsed.message);

  try {
    const { status, body, retryAfter } = await storeFetch(visitor.host, options.path, {
      method: 'POST',
      body: parsed.value,
      clientIp: clientIp(request.headers, env().clientIpHeader),
      origin: requestOrigin(request),
      userAgent: options.path === '/orders' ? request.headers.get('user-agent') : null,
    });
    if (status >= 200 && status < 300 && options.accept(body)) return answer(status, body);
    if (status >= 400 && status < 500) {
      return refuse(status, publicMessage(status, body, fallback), retryAfter ? { 'retry-after': retryAfter } : undefined);
    }
    console.error(`${options.path} answered ${status}`);
    return refuse(502, fallback);
  } catch (error) {
    console.error(`${options.path} failed: ${(error as Error).message}`);
    return refuse(502, fallback);
  }
}

/** `http://shop.localhost:3003` or `https://shop.example`: the address the browser used, from the host header and the proxy's scheme */
export function requestOrigin(request: Request): string | null {
  const host = request.headers.get('host');
  if (!host) return null;
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const scheme = forwarded === 'http' || forwarded === 'https' ? forwarded : new URL(request.url).protocol.replace(':', '');
  return `${scheme}://${host}`;
}

export const isQuoteResponse = (body: unknown) => Array.isArray((body as { lines?: unknown } | null)?.lines);
export const isOrderResponse = (body: unknown) => {
  const order = body as { order_number?: unknown; total?: unknown } | null;
  return typeof order?.order_number === 'string' && order.order_number !== '' && typeof order.total === 'string';
};
export const isPaymentStart = (body: unknown) => typeof (body as { redirect_url?: unknown } | null)?.redirect_url === 'string';
