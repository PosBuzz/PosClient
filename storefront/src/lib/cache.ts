/**
 * A small in-process cache with a lifetime per entry. The API's signature headers change every second, so a cache keyed on
 * request headers would never hit: callers key on host + path + query (storefront-api.md section 2). Concurrent misses share
 * one load; a failed load is forgotten.
 */
export class TtlCache {
  private entries = new Map<string, { expires: number; value: Promise<unknown> }>();

  constructor(
    private readonly maxEntries = 500,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > this.now()) {
      // Re-inserted so the least recently used entry is the first one
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.value as Promise<T>;
    }
    const value = load();
    const entry = { expires: this.now() + ttlMs, value };
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
    value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    return value;
  }

  clear() {
    this.entries.clear();
  }

  /** Forgets every entry whose key matches */
  deleteWhere(matches: (key: string) => boolean) {
    for (const key of [...this.entries.keys()]) {
      if (matches(key)) this.entries.delete(key);
    }
  }

  get size() {
    return this.entries.size;
  }
}

/**
 * One cache per name for the whole server process. Next builds the proxy and the route handlers separately, so a plain
 * module constant could give `/api/revalidate` its own copy that clears nothing the pages read.
 */
export function sharedCache(name: string, maxEntries: number): TtlCache {
  const store = globalThis as unknown as { __storeCaches?: Map<string, TtlCache> };
  store.__storeCaches ??= new Map();
  let cache = store.__storeCaches.get(name);
  if (!cache) {
    cache = new TtlCache(maxEntries);
    store.__storeCaches.set(name, cache);
  }
  return cache;
}

export const gateCache = () => sharedCache('gate', 2000);
export const apiCache = () => sharedCache('api', 500);

/** Forgets everything cached for one host: where it leads, and every answer read for it */
export function forgetHost(host: string) {
  gateCache().deleteWhere((key) => key === host);
  apiCache().deleteWhere((key) => key.startsWith(`${host} `));
}
