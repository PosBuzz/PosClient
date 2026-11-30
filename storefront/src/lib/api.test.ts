import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiPath, config, fakeFetch, HOST, json, product, resolved } from '@/test/fixtures';
import { getConfig, getProduct, getProducts, getResolved, getSitemapData, getSlugRedirect, getTags, productQueryString, responseCache } from './api';
import { TtlCache } from './cache';
import { StoreApiError } from './store-fetch';

beforeEach(() => responseCache.clear());

describe('response cache', () => {
  it('[SF-CACHE-001] answers from memory until the lifetime ends', async () => {
    let now = 0;
    const cache = new TtlCache(10, () => now);
    const load = vi.fn(async () => now);
    expect(await cache.get('k', 100, load)).toBe(0);
    now = 99;
    expect(await cache.get('k', 100, load)).toBe(0);
    now = 100;
    expect(await cache.get('k', 100, load)).toBe(100);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('[SF-CACHE-002] concurrent misses share one load and a failure is not kept', async () => {
    const cache = new TtlCache();
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error('down');
      return 'ok';
    });
    const [a, b] = await Promise.allSettled([cache.get('k', 1000, load), cache.get('k', 1000, load)]);
    expect([a.status, b.status]).toEqual(['rejected', 'rejected']);
    expect(load).toHaveBeenCalledTimes(1);
    fail = false;
    expect(await cache.get('k', 1000, load)).toBe('ok');
  });
  it('[SF-CACHE-003] drops the least recently used entry when full', async () => {
    const cache = new TtlCache(2);
    const load = vi.fn(async () => 1);
    await cache.get('a', 1000, load);
    await cache.get('b', 1000, load);
    await cache.get('a', 1000, load);
    await cache.get('c', 1000, load); // pushes out b
    await cache.get('a', 1000, load);
    expect(load).toHaveBeenCalledTimes(3);
    await cache.get('b', 1000, load);
    expect(load).toHaveBeenCalledTimes(4);
    expect(cache.size).toBe(2);
  });
});

describe('store API reads', () => {
  it('[SF-API-001] caches by host, path and query although the signature changes every second', async () => {
    const calls = fakeFetch(() => json(200, { items: [], next_cursor: null }));
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await getProducts(HOST, { q: 'red', sort: 'price_asc' });
    vi.spyOn(Date, 'now').mockReturnValue(1_005_000);
    await getProducts(HOST, { sort: 'price_asc', q: 'red' });
    expect(calls).toHaveLength(1);
    await getProducts('other.localhost', { q: 'red', sort: 'price_asc' });
    await getProducts(HOST, { q: 'blue', sort: 'price_asc' });
    expect(calls).toHaveLength(3);
    expect(calls[0].headers['x-store-host']).toBe(HOST);
    expect(calls[1].headers['x-store-host']).toBe('other.localhost');
    vi.restoreAllMocks();
  });
  it('[SF-API-002] asks again once the 30 seconds the API allows are over', async () => {
    const calls = fakeFetch(() => json(200, []));
    vi.resetModules();
    vi.useFakeTimers({ now: 5_000_000 });
    const fresh = await import('./api');
    await fresh.getCategories(HOST);
    vi.setSystemTime(5_029_999);
    await fresh.getCategories(HOST);
    expect(calls).toHaveLength(1);
    vi.setSystemTime(5_030_000);
    await fresh.getCategories(HOST);
    expect(calls).toHaveLength(2);
    vi.useRealTimers();
  });
  it('[SF-API-003] a product slug is encoded once, and an unusable one is never sent', async () => {
    const calls = fakeFetch(() => json(200, product));
    await getProduct(HOST, 'লাল শাড়ি/x');
    expect(apiPath(calls[0])).toBe(`/products/${encodeURIComponent('লাল শাড়ি/x')}`);
    expect(await getProduct(HOST, '..')).toBeNull();
    expect(await getSlugRedirect(HOST, 'product', '..')).toBeNull();
    expect(calls).toHaveLength(1);
  });
  it('[SF-API-004] "not found" is an answer; a slug redirect gives the new slug or null', async () => {
    fakeFetch((call) => (apiPath(call) === '/slug-redirects/product/old' ? json(200, { to_slug: 'new' }) : json(404, { message: 'No.' })));
    expect(await getProduct(HOST, 'gone')).toBeNull();
    expect(await getSlugRedirect(HOST, 'product', 'old')).toBe('new');
    expect(await getSlugRedirect(HOST, 'tag', 'other')).toBeNull();
    await expect(getTags(HOST)).rejects.toMatchObject({ status: 404 });
  });
  it('[SF-API-005] other failures throw and are tried again next time', async () => {
    const calls = fakeFetch(() => json(429, { message: 'Too many requests.' }));
    await expect(getSitemapData(HOST)).rejects.toBeInstanceOf(StoreApiError);
    await expect(getSitemapData(HOST)).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(2);
  });
  it('[SF-API-006] resolve and config ask for the signed host', async () => {
    const calls = fakeFetch((call) => (apiPath(call).startsWith('/resolve') ? json(200, resolved()) : json(200, config)));
    expect(await getResolved(HOST)).toMatchObject({ shop_id: 7 });
    expect(await getConfig(HOST)).toMatchObject({ shop_name: 'Demo Shop' });
    expect(apiPath(calls[0])).toBe(`/resolve?host=${HOST}`);
    expect(apiPath(calls[1])).toBe('/config');
  });
  it('[SF-API-007] the query string has a fixed order and leaves out empty values', () => {
    expect(productQueryString({ limit: 8, q: '', tag: 'eid', cursor: undefined })).toBe('?tag=eid&limit=8');
    expect(productQueryString({})).toBe('');
  });
});
