import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as health } from '@/app/api/health/route';
import { POST as orders } from '@/app/api/orders/route';
import { POST as quoteRoute } from '@/app/api/quote/route';
import { GET as icon } from '@/app/icon.svg/route';
import { GET as manifest } from '@/app/manifest.webmanifest/route';
import { GET as robots } from '@/app/robots.txt/route';
import { GET as sitemap } from '@/app/sitemap.xml/route';
import { apiPath, config, fakeFetch, json, quote, resolved } from '@/test/fixtures';
import { responseCache } from './api';

beforeEach(() => {
  responseCache.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://internal/api/quote', {
    method: 'POST',
    headers: { host: 'demo.localhost:3003', 'content-type': 'application/json', origin: 'http://demo.localhost:3003', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const cart = { items: [{ variant_id: 11, qty: 2 }] };

describe('POST /api/quote', () => {
  it('[SF-QUOTE-001] signs for the request host and sends only documented fields', async () => {
    const calls = fakeFetch(() => json(200, quote()));
    const response = await quoteRoute(post({ ...cart, total: '1', items: [{ variant_id: 11, qty: 2, unit_price: '1' }] }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(quote());
    expect(apiPath(calls[0])).toBe('/quote');
    expect(calls[0].headers['x-store-host']).toBe('demo.localhost');
    expect(calls[0].body).toEqual(cart);
  });
  it('[SF-QUOTE-002] sends on only the address our own proxy saw, never the browser\'s X-Forwarded-For', async () => {
    const calls = fakeFetch(() => json(200, quote()));
    await quoteRoute(post(cart, { 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '203.0.113.9' }));
    expect(calls[0].headers['x-forwarded-for']).toBeUndefined();
    vi.stubEnv('STOREFRONT_CLIENT_IP_HEADER', 'x-real-ip');
    await quoteRoute(post(cart, { 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '203.0.113.9' }));
    expect(calls[1].headers['x-forwarded-for']).toBe('203.0.113.9');
  });
  it('[SF-QUOTE-003] refuses another origin, other content types, big or broken bodies, without calling the API', async () => {
    const calls = fakeFetch(() => json(200, quote()));
    expect((await quoteRoute(post(cart, { origin: 'http://evil.example' }))).status).toBe(403);
    expect((await quoteRoute(post(cart, { origin: 'null' }))).status).toBe(403);
    expect((await quoteRoute(post(cart, { 'content-type': 'text/plain' }))).status).toBe(415);
    expect((await quoteRoute(post({ ...cart, pad: 'x'.repeat(9000) }))).status).toBe(413);
    expect((await quoteRoute(post('{oops'))).status).toBe(400);
    expect((await quoteRoute(post({ items: [] }))).status).toBe(400);
    expect((await quoteRoute(post(cart, { host: '127.0.0.1' }))).status).toBe(404);
    expect(calls).toHaveLength(0);
  });
  it('[SF-QUOTE-004] passes the API\'s words and Retry-After, hides everything else', async () => {
    fakeFetch(() => json(429, { message: 'Too many requests. Please wait a moment and try again.' }, { 'retry-after': '41' }));
    const limited = await quoteRoute(post(cart));
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '41']);
    expect(await limited.json()).toEqual({ message: 'Too many requests. Please wait a moment and try again.' });
    for (const answer of [json(500, { message: 'Internal server error' }), json(200, { nothing: true }), new Response('<html>', { status: 502 })]) {
      fakeFetch(() => answer);
      const response = await quoteRoute(post(cart));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ message: 'We could not price your cart. Please try again.' });
    }
    fakeFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    expect((await quoteRoute(post(cart))).status).toBe(502);
  });
});

describe('POST /api/orders', () => {
  const order = {
    idempotency_key: 'k'.repeat(32),
    ...cart,
    customer: { name: 'Rahima', phone: '01712345678' },
    address: { line: 'House 5, Road 2', area: 'INSIDE_DHAKA' },
    consent: { terms: true },
  };

  it('[SF-ORDER-002] is closed while ordering is switched off, and calls nothing', async () => {
    vi.stubEnv('STOREFRONT_ORDERS_ENABLED', 'false');
    const calls = fakeFetch(() => json(201, {}));
    const response = await orders(post(order));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: 'Online ordering is not open yet.' });
    expect(calls).toHaveLength(0);
  });
  it('[SF-ORDER-003] a backend without the route is a plain failure, never an order and never framework text', async () => {
    vi.stubEnv('STOREFRONT_ORDERS_ENABLED', 'true');
    fakeFetch(() => json(404, { message: 'Cannot POST /api/v1/public/store/orders' }));
    const response = await orders(post(order));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ message: 'We could not place your order. Please try again or contact the shop.' });
  });
  it('[SF-ORDER-004] answers success only for a real order, and keeps the API\'s 409 words', async () => {
    vi.stubEnv('STOREFRONT_ORDERS_ENABLED', 'true');
    fakeFetch(() => json(200, { ok: true }));
    expect((await orders(post(order))).status).toBe(502);
    const calls = fakeFetch(() => json(201, { order_number: 'W-1042', total: '2705.00' }));
    expect((await orders(post(order))).status).toBe(201);
    expect(apiPath(calls[0])).toBe('/orders');
    expect(calls[0].body).toMatchObject({ payment_method: 'COD', idempotency_key: 'k'.repeat(32) });
    fakeFetch(() => json(409, { message: 'Only 1 left of Cotton Panjabi (M). Please update your cart.' }));
    expect(await (await orders(post(order))).json()).toEqual({ message: 'Only 1 left of Cotton Panjabi (M). Please update your cart.' });
  });
});

const get = (host: string) => new Request('http://internal/x', { headers: { host } });
const shopApi = (status: 'LIVE' | 'DRAFT' = 'LIVE') =>
  fakeFetch((call) => {
    const path = apiPath(call);
    if (path.startsWith('/resolve')) return json(200, resolved({ status }));
    if (path === '/config') return json(200, config);
    return json(200, { products: [{ slug: 'p', updated_at: '2026-01-01T00:00:00.000Z' }], categories: [], tags: [] });
  });

describe('per-shop files', () => {
  it('[SF-FILE-001] robots.txt and sitemap.xml use the visitor\'s host', async () => {
    shopApi();
    expect(await (await robots(get('demo.localhost:3003'))).text()).toContain('Sitemap: http://demo.localhost:3003/sitemap.xml');
    const map = await sitemap(get('demo.localhost:3003'));
    expect(map.headers.get('content-type')).toContain('application/xml');
    expect(await map.text()).toContain('<loc>http://demo.localhost:3003/products/p</loc>');
    expect((await robots(get('bad host'))).status).toBe(404);
  });
  it('[SF-FILE-002] no sitemap for a staging copy or a store that is not live', async () => {
    shopApi('DRAFT');
    expect((await sitemap(get('demo.localhost'))).status).toBe(404);
    responseCache.clear();
    shopApi();
    vi.stubEnv('STOREFRONT_NOINDEX', 'true');
    expect((await sitemap(get('demo.localhost'))).status).toBe(404);
    expect(await (await robots(get('demo.localhost'))).text()).toContain('Disallow: /\n');
  });
  it('[SF-FILE-003] manifest and icon carry the shop\'s name', async () => {
    shopApi();
    expect(await (await manifest(get('demo.localhost'))).json()).toMatchObject({ name: 'Demo Shop', icons: [{ src: '/icon.svg' }] });
    const svg = await icon(get('demo.localhost'));
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(await svg.text()).toContain('>D</text>');
    expect((await manifest(get('bad host'))).status).toBe(404);
    expect((await icon(get('bad host'))).status).toBe(404);
  });
  it('[SF-FILE-004] the health check needs no API', async () => {
    expect(await health().json()).toEqual({ status: 'ok' });
  });
});
