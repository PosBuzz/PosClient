import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';
import { fakeFetch, json, resolved } from '@/test/fixtures';
import { clearGateCache, gate, gatePage } from './gate';

beforeEach(() => {
  clearGateCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const request = (url: string, host: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers: { host, ...headers } });

describe('what happens before a page renders', () => {
  it('[SF-GATE-001] a live primary host passes, asked once', async () => {
    const calls = fakeFetch(() => json(200, resolved()));
    expect(await gate({ host: 'demo.localhost', port: '3003' }, '/')).toEqual({ kind: 'pass' });
    expect(await gate({ host: 'demo.localhost', port: '3003' }, '/products')).toEqual({ kind: 'pass' });
    expect(calls).toHaveLength(1);
  });
  it('[SF-GATE-002] a secondary host moves to the primary one with path and query', async () => {
    fakeFetch(() => json(200, resolved({ is_primary_host: false, primary_host: 'main.localhost' })));
    expect(await gate({ host: 'demo.localhost', port: '3003' }, '/products?q=a')).toEqual({ kind: 'redirect', location: 'http://main.localhost:3003/products?q=a' });
  });
  it.each([
    ['DRAFT', 'draft'],
    ['SUSPENDED', 'closed'],
  ] as const)('[SF-GATE-003] a %s store shows the %s page', async (status, page) => {
    fakeFetch(() => json(200, resolved({ status })));
    expect(await gate({ host: 'demo.localhost', port: null }, '/')).toEqual({ kind: 'page', page });
  });
  it('[SF-GATE-004] an unknown host is not found; an API failure is "be right back", not "no shop"', async () => {
    fakeFetch(() => json(404, { message: 'Store not found.' }));
    expect(await gate({ host: 'nobody.localhost', port: null }, '/')).toEqual({ kind: 'page', page: 'unknown' });
    fakeFetch(() => json(500, {}));
    expect(await gate({ host: 'demo.localhost', port: null }, '/')).toEqual({ kind: 'page', page: 'unavailable' });
    fakeFetch(() => {
      throw new Error('fetch failed');
    });
    expect(await gate({ host: 'demo.localhost', port: null }, '/')).toEqual({ kind: 'page', page: 'unavailable' });
  });
  it('[SF-GATE-005] status pages carry the right status, noindex and Retry-After', () => {
    expect(gatePage('unknown')).toMatchObject({ status: 404, headers: { 'x-robots-tag': 'noindex' } });
    expect(gatePage('unknown').headers['retry-after']).toBeUndefined();
    expect(gatePage('closed')).toMatchObject({ status: 503, headers: { 'retry-after': '3600' } });
    expect(gatePage('draft').body).toContain('Coming soon');
    expect(gatePage('unavailable').headers['retry-after']).toBe('60');
  });
});

describe('proxy', () => {
  it('[SF-PROXY-001] uses Host, never X-Forwarded-Host', async () => {
    const calls = fakeFetch(() => json(200, resolved()));
    await proxy(request('http://internal/', 'demo.localhost:3003', { 'x-forwarded-host': 'evil.localhost' }));
    expect(calls[0].headers['x-store-host']).toBe('demo.localhost');
  });
  it('[SF-PROXY-002] adds a fresh nonce policy to a live page', async () => {
    fakeFetch(() => json(200, resolved()));
    const first = await proxy(request('http://internal/', 'demo.localhost'));
    const second = await proxy(request('http://internal/', 'demo.localhost'));
    const policy = first.headers.get('content-security-policy')!;
    expect(policy).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(second.headers.get('content-security-policy')).not.toBe(policy);
    expect(first.headers.get('x-robots-tag')).toBeNull();
  });
  it('[SF-PROXY-003] a staging copy tells search engines to stay out', async () => {
    vi.stubEnv('STOREFRONT_NOINDEX', 'true');
    fakeFetch(() => json(200, resolved()));
    expect((await proxy(request('http://internal/', 'demo.localhost'))).headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });
  it('[SF-PROXY-004] answers 302 (temporary, never 301) for a secondary host, 503 for a closed shop, 404 for a bad one', async () => {
    fakeFetch(() => json(200, resolved({ is_primary_host: false, primary_host: 'shop.example.com' })));
    const moved = await proxy(request('http://internal/about?x=1', 'demo.localhost'));
    expect([moved.status, moved.headers.get('location')]).toEqual([302, 'https://shop.example.com/about?x=1']);
    clearGateCache();
    fakeFetch(() => json(200, resolved({ status: 'SUSPENDED' })));
    const closed = await proxy(request('http://internal/', 'demo.localhost'));
    expect(closed.status).toBe(503);
    expect(await closed.text()).toContain('Temporarily closed');
    expect((await proxy(request('http://internal/', '127.0.0.1'))).status).toBe(404);
  });
});

describe('search engines and previews', () => {
  const TOKEN = 'p'.repeat(43);
  const hidden = { indexable: false, search_console_token: null, local_business: false };
  const draftPreview = resolved({ status: 'DRAFT', preview: true, seo: hidden });
  const forwarded = (response: Response) => response.headers.get('x-middleware-request-x-store-preview');

  it('[SF-GATE-006] a shop closed to search engines answers every page with noindex', async () => {
    fakeFetch(() => json(200, resolved({ seo: hidden })));
    const response = await proxy(request('http://internal/', 'demo.localhost'));
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('[SF-PREV-001] a preview link keeps the token in a cookie of this host and leaves a clean address', async () => {
    const calls = fakeFetch(() => json(200, draftPreview));
    const response = await proxy(request(`http://internal/?preview=${TOKEN}&x=1`, 'demo.localhost:3003'));
    expect(calls[0].url).toContain(`preview=${TOKEN}`);
    expect([response.status, response.headers.get('location')]).toEqual([302, 'http://demo.localhost:3003/?x=1']);
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain(`sf_preview=${TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).not.toMatch(/Secure/i);
    const real = await proxy(request(`http://internal/?preview=${TOKEN}`, 'www.shop.com'));
    expect(real.headers.get('set-cookie')).toMatch(/Secure/i);
  });

  it('[SF-PREV-002] with the cookie the draft is asked afresh every time, never indexed or cached, and handed to the page', async () => {
    const calls = fakeFetch(() => json(200, draftPreview));
    const visit = () => proxy(request('http://internal/', 'demo.localhost', { cookie: `sf_preview=${TOKEN}` }));
    const response = await visit();
    await visit();
    expect(calls).toHaveLength(2);
    expect(response.status).toBe(200);
    expect(forwarded(response)).toBe(TOKEN);
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    // Someone without the cookie still gets the public answer, not this one
    fakeFetch(() => json(200, resolved({ status: 'DRAFT' })));
    expect((await proxy(request('http://internal/', 'demo.localhost'))).status).toBe(503);
  });

  it('[SF-PREV-003] a browser cannot hand the page a token itself; a dead or abandoned token is forgotten', async () => {
    const calls = fakeFetch(() => json(200, resolved()));
    const forged = await proxy(request('http://internal/', 'demo.localhost', { 'x-store-preview': TOKEN }));
    expect(forwarded(forged)).toBeNull();
    expect(forged.headers.get('x-middleware-override-headers')).not.toContain('x-store-preview');
    // revoked: the API answers a normal, not-preview shop
    clearGateCache();
    const dead = await proxy(request('http://internal/', 'demo.localhost', { cookie: `sf_preview=${TOKEN}` }));
    expect(forwarded(dead)).toBeNull();
    expect(dead.headers.get('set-cookie')).toMatch(/sf_preview=;/);
    const off = await proxy(request('http://internal/?preview=off', 'demo.localhost', { cookie: `sf_preview=${TOKEN}` }));
    expect([off.status, off.headers.get('location')]).toEqual([302, 'http://demo.localhost/']);
    expect(off.headers.get('set-cookie')).toMatch(/sf_preview=;/);
    expect(calls.at(-1)!.url).not.toContain('preview=');
  });

  it('[SF-PREV-004] a preview of a shop that is not live shows the home and About pages, not the closed catalogue', async () => {
    fakeFetch(() => json(200, draftPreview));
    const at = (path: string) => gate({ host: 'demo.localhost', port: null }, path, TOKEN);
    for (const path of ['/', '/about', '/?x=1']) expect(await at(path)).toEqual({ kind: 'pass', noindex: true, preview: true });
    for (const path of ['/products', '/checkout', '/categories/c']) expect(await at(path)).toEqual({ kind: 'page', page: 'preview_only' });
    fakeFetch(() => json(200, resolved({ preview: true, seo: hidden })));
    expect(await at('/products')).toEqual({ kind: 'pass', noindex: true, preview: true });
  });
});
