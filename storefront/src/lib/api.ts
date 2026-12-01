/** Server-side reads of the public store API, cached by host + path + query. */
import { cache as perRequest } from 'react';
import { apiCache } from './cache';
import type {
  Collection,
  ProductDetail,
  ProductPage,
  Resolved,
  SitemapData,
  StoreConfig,
} from './contract';
import { StoreApiError, storeFetch } from './store-fetch';
import { encodeSlug, isUsableSlug } from './slug';

/** The lifetimes the API itself asks for (section 2): catalogue 30 s, resolve and config 15 s */
export const CATALOG_TTL_MS = 30_000;
export const SITE_TTL_MS = 15_000;

export const responseCache = apiCache();

type Found<T> = { found: true; data: T } | { found: false };

/** A cached read. "Not found" is an answer and is cached like one; every other failure throws and is not cached. */
function read<T>(host: string, path: string, ttlMs: number): Promise<Found<T>> {
  return responseCache.get<Found<T>>(`${host} ${path}`, ttlMs, async () => {
    const { status, body } = await storeFetch(host, path);
    if (status === 200 && body !== null) return { found: true, data: body as T };
    if (status === 404) return { found: false };
    throw new StoreApiError(status, body);
  });
}

const orNull = <T>(result: Found<T>) => (result.found ? result.data : null);

async function must<T>(result: Promise<Found<T>>): Promise<T> {
  const answer = await result;
  if (!answer.found) throw new StoreApiError(404, null);
  return answer.data;
}

/** With a preview token the answer carries the draft site, so it is read fresh and never cached */
export const getResolved = perRequest(async (host: string, preview?: string) => {
  const path = `/resolve?host=${encodeURIComponent(host)}`;
  if (!preview) return orNull(await read<Resolved>(host, path, SITE_TTL_MS));
  const { status, body } = await storeFetch(host, `${path}&preview=${encodeURIComponent(preview)}`);
  if (status === 200 && body !== null) return body as Resolved;
  if (status === 404) return null;
  throw new StoreApiError(status, body);
});

export const getConfig = perRequest(async (host: string) => orNull(await read<StoreConfig>(host, '/config', SITE_TTL_MS)));

export const getCategories = perRequest((host: string) => must(read<Collection[]>(host, '/categories', CATALOG_TTL_MS)));

export const getTags = perRequest((host: string) => must(read<Collection[]>(host, '/tags', CATALOG_TTL_MS)));

export const getSitemapData = (host: string) => must(read<SitemapData>(host, '/sitemap-data', CATALOG_TTL_MS));

export interface ProductQuery {
  category?: string;
  tag?: string;
  q?: string;
  sort?: string;
  cursor?: string;
  limit?: number;
}

export function productQueryString(query: ProductQuery): string {
  const params = new URLSearchParams();
  // A fixed order, so the same question is the same cache key
  for (const key of ['category', 'tag', 'q', 'sort', 'cursor', 'limit'] as const) {
    const value = query[key];
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const getProducts = (host: string, query: ProductQuery) =>
  must(read<ProductPage>(host, `/products${productQueryString(query)}`, CATALOG_TTL_MS));

export const getProduct = perRequest(async (host: string, slug: string) =>
  isUsableSlug(slug) ? orNull(await read<ProductDetail>(host, `/products/${encodeSlug(slug)}`, CATALOG_TTL_MS)) : null,
);

/** The new slug of a renamed product, category or tag, or null */
export async function getSlugRedirect(host: string, entity: 'product' | 'category' | 'tag', slug: string) {
  if (!isUsableSlug(slug)) return null;
  const found = await read<{ to_slug: string }>(host, `/slug-redirects/${entity}/${encodeSlug(slug)}`, CATALOG_TTL_MS);
  return found.found ? found.data.to_slug : null;
}
