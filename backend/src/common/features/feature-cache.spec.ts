import { InMemoryFeatureCache } from './feature-cache';

describe('InMemoryFeatureCache', () => {
  it('[BE-FEAT-004] a value lives until its ttl, then is gone', async () => {
    let now = 1_000;
    const cache = new InMemoryFeatureCache(() => now);
    await cache.set('k', { a: 1 }, 60_000);
    expect(await cache.get('k')).toEqual({ a: 1 });
    now += 59_999;
    expect(await cache.get('k')).toEqual({ a: 1 });
    now += 1;
    expect(await cache.get('k')).toBeUndefined();
  });

  it('[BE-FEAT-005] delete drops one key and clear drops all', async () => {
    const cache = new InMemoryFeatureCache();
    await cache.set('a', 1, 60_000);
    await cache.set('b', 2, 60_000);
    await cache.delete('a');
    expect(await cache.get('a')).toBeUndefined();
    expect(await cache.get('b')).toBe(2);
    await cache.clear();
    expect(await cache.get('b')).toBeUndefined();
  });
});
