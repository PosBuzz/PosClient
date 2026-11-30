import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { image } from '@/test/fixtures';
import { clientIp } from './client-ip';
import { contentSecurityPolicy } from './csp';
import { env } from './env';
import { publicMessage, GENERIC_ERROR } from './errors';
import { originOf, parseHost } from './host';
import { shopIcon } from './icon';
import { newIdempotencyKey } from './idempotency';
import { imageAt, srcSet } from './images';
import { listingHref, listingParams } from './listing';
import { formatMoney, isZero, priceRange } from './money';
import { signedHeaders } from './sign';
import { categoryPath, decodeSlug, isUsableSlug, productPath, tagPath } from './slug';

describe('host and signature', () => {
  it('[SF-HOST-001] lowercases and drops the port and a trailing dot', () => {
    expect(parseHost('Demo.PosBuzz.XYZ.:3003')).toEqual({ host: 'demo.posbuzz.xyz', port: '3003' });
    expect(parseHost('demo.localhost')).toEqual({ host: 'demo.localhost', port: null });
  });
  it.each(['', 'a b', 'evil.com/x', '127.0.0.1', '-a.com', 'a:port', '[::1]', 'a..b', `${'a'.repeat(254)}`])(
    '[SF-HOST-002] refuses %j',
    (raw) => expect(parseHost(raw)).toBeNull(),
  );
  it('[SF-HOST-003] real domains are https without a port, *.localhost is http with it', () => {
    expect(originOf('shop.posbuzz.store', '8443')).toBe('https://shop.posbuzz.store');
    expect(originOf('demo.localhost', '3003')).toBe('http://demo.localhost:3003');
    expect(originOf('demo.localhost', '80')).toBe('http://demo.localhost');
    expect(originOf('localhost', null)).toBe('http://localhost');
    expect(originOf('notlocalhost', null)).toBe('https://notlocalhost');
  });
  it('[SF-SIGN-001] signs "<unix seconds>.<host>" with HMAC-SHA256, as the API verifies it', () => {
    const headers = signedHeaders('demo.localhost', 's'.repeat(32), 1_700_000_000_999);
    expect(headers).toEqual({
      'x-store-host': 'demo.localhost',
      'x-store-timestamp': '1700000000',
      'x-store-signature': createHmac('sha256', 's'.repeat(32)).update('1700000000.demo.localhost').digest('hex'),
    });
  });
});

describe('environment', () => {
  it('[SF-ENV-001] refuses to run in production without the shared secret', () => {
    expect(() => env({ NODE_ENV: 'production' })).toThrow('STORE_INTERNAL_SECRET');
  });
  it('[SF-ENV-002] ordering is on unless switched off; noindex and the visitor address header are off unless set', () => {
    const defaults = env({});
    expect(defaults).toMatchObject({ ordersEnabled: true, noindex: false, clientIpHeader: null, apiUrl: 'http://127.0.0.1:8000' });
    expect(defaults.secret).toBe('dev-store-internal-secret-not-for-production');
    expect(env({ STOREFRONT_ORDERS_ENABLED: 'false' }).ordersEnabled).toBe(false);
    expect(
      env({ NODE_ENV: 'production', STORE_INTERNAL_SECRET: 'x', STORE_API_URL: 'http://api:8000/', STOREFRONT_ORDERS_ENABLED: 'true', STOREFRONT_NOINDEX: 'true', STOREFRONT_CLIENT_IP_HEADER: ' X-Real-IP ' }),
    ).toMatchObject({ production: true, ordersEnabled: true, noindex: true, clientIpHeader: 'x-real-ip', apiUrl: 'http://api:8000' });
  });
});

describe('visitor address', () => {
  it('[SF-IP-001] sends nothing unless a proxy header is configured, whatever the browser claims', () => {
    expect(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '1.2.3.4' }), null)).toBeNull();
  });
  it('[SF-IP-002] takes the last entry, the one our own proxy appended, and only a real address', () => {
    const headers = new Headers({ 'x-forwarded-for': '9.9.9.9, 203.0.113.5', bad: 'not-an-ip' });
    expect(clientIp(headers, 'x-forwarded-for')).toBe('203.0.113.5');
    expect(clientIp(headers, 'bad')).toBeNull();
    expect(clientIp(headers, 'missing')).toBeNull();
  });
});

describe('what a visitor is told', () => {
  it('[SF-ERR-001] shows the API message for 400, 404, 409 and 429', () => {
    for (const status of [400, 404, 409, 429]) expect(publicMessage(status, { message: 'Only 1 left.' })).toBe('Only 1 left.');
  });
  it.each([
    [404, { message: 'Cannot POST /api/v1/public/store/orders' }],
    [500, { message: 'Internal server error' }],
    [403, { message: 'Invalid store signature.' }],
    [429, { message: 'ThrottlerException: Too Many Requests' }],
    [400, { message: 'Unexpected token } in JSON at position 3' }],
    [400, { message: ['a', 'b'] }],
    [400, { message: 'x'.repeat(201) }],
    [400, null],
  ])('[SF-ERR-002] never shows framework or odd text (%i %j)', (status, body) => {
    expect(publicMessage(status, body)).toBe(GENERIC_ERROR);
  });
});

describe('money, slugs and pictures', () => {
  it('[SF-MONEY-001] formats the string with Bangladeshi grouping without turning it into a number', () => {
    expect(formatMoney('1250.00')).toBe('৳1,250');
    expect(formatMoney('1234567.50')).toBe('৳12,34,567.50');
    expect(formatMoney('99.05')).toBe('৳99.05');
    expect(formatMoney('-40.00')).toBe('-৳40');
    expect(formatMoney(80)).toBe('৳80');
    expect(formatMoney('9007199254740993.00')).toBe('৳9,00,71,99,25,47,40,993');
    expect(formatMoney('odd')).toBe('৳odd');
  });
  it('[SF-MONEY-002] one price or a range, and zero is zero', () => {
    expect(priceRange('10.00', '10.00')).toBe('৳10');
    expect(priceRange('10.00', '20.00')).toBe('৳10 – ৳20');
    expect(isZero('0.00')).toBe(true);
    expect(isZero('0.50')).toBe(false);
  });
  it('[SF-SLUG-001] a Bangla slug is percent-encoded once in every path', () => {
    const slug = 'শাড়ি';
    const encoded = encodeURIComponent(slug);
    expect(productPath(slug)).toBe(`/products/${encoded}`);
    expect(categoryPath(slug)).toBe(`/categories/${encoded}`);
    expect(tagPath(slug)).toBe(`/tags/${encoded}`);
    expect(decodeSlug(encoded)).toBe(slug);
    expect(decodeSlug(slug)).toBe(slug);
    expect(decodeSlug('100%')).toBe('100%');
  });
  it('[SF-SLUG-002] a slug that could change the request path is not one', () => {
    for (const bad of ['', '.', '..', 'a\u0000b', 'x'.repeat(201)]) expect(isUsableSlug(bad)).toBe(false);
    expect(isUsableSlug('a/b')).toBe(true); // encoded, so it stays one segment
  });
  it('[SF-IMG-001] widths go into the URL template', () => {
    expect(imageAt(image(3), 480)).toBe('https://res.cloudinary.com/demo/image/upload/w_480/p3');
    expect(srcSet(image(3), [1, 2])).toBe('https://res.cloudinary.com/demo/image/upload/w_1/p3 1w, https://res.cloudinary.com/demo/image/upload/w_2/p3 2w');
  });
});

describe('listing query string', () => {
  it('[SF-LIST-001] searches from 2 characters, caps at 80 and strips control characters', () => {
    expect(listingParams({ q: ' a ' })).toMatchObject({ q: 'a', search: undefined });
    expect(listingParams({ q: 'ab\u0000cd' })).toMatchObject({ search: 'ab cd' });
    expect(listingParams({ q: 'x'.repeat(100) }).q).toHaveLength(80);
    expect(listingParams({ q: ['red', 'blue'] }).search).toBe('red');
  });
  it('[SF-LIST-002] an unknown sort is newest and an oversized cursor is dropped', () => {
    expect(listingParams({ sort: 'drop table', cursor: 'c'.repeat(301) })).toMatchObject({ sort: 'newest', cursor: undefined });
    expect(listingParams({ sort: 'price_desc', cursor: 'abc' })).toMatchObject({ sort: 'price_desc', cursor: 'abc' });
  });
  it('[SF-LIST-003] links carry only what differs from the first page', () => {
    expect(listingHref('/products', { sort: 'newest' })).toBe('/products');
    expect(listingHref('/products', { q: 'a b', sort: 'price_asc', cursor: 'c=' })).toBe('/products?q=a+b&sort=price_asc&cursor=c%3D');
  });
});

describe('page security', () => {
  it('[SF-CSP-001] scripts need the nonce; eval and websockets only in development', () => {
    const policy = contentSecurityPolicy('abc', false);
    expect(policy).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic';");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('unsafe-eval');
    expect(policy).not.toContain('ws:');
    expect(contentSecurityPolicy('abc', true)).toContain("'unsafe-eval'");
  });
  it('[SF-ICON-001] the icon is the first letter, with nothing a name can break out of', () => {
    expect(shopIcon('  rupkotha', '#000000', '#ffffff')).toContain('>R</text>');
    expect(shopIcon('<script>', '"/><x', '#fff')).not.toContain('<x');
    expect(shopIcon('<script>', '#000', '#fff')).toContain('&#60;</text>');
    expect(shopIcon('', '#000', '#fff')).toContain('>S</text>');
    expect(shopIcon('শাড়ি ঘর', '#000', '#fff')).toContain('>শা</text>');
  });
  it('[SF-ORDER-001] idempotency keys fit the contract and differ', () => {
    const first = newIdempotencyKey();
    expect(first).toMatch(/^[a-f0-9]{32}$/);
    expect(newIdempotencyKey()).not.toBe(first);
  });
});
