import { TtlCache } from './cache';
import type { Resolved } from './contract';
import { originOf, type VisitorHost } from './host';
import { StoreApiError, storeFetch } from './store-fetch';

/**
 * What happens to a request before any page renders (PLAN 4.4 and 8.4): an unknown address is a 404, a store that is not
 * live answers 503 with its own page, a secondary host moves to the primary one. Done in the proxy because only there can
 * the status code be chosen.
 */
export type GatePage = 'unknown' | 'draft' | 'closed' | 'unavailable';
export type Gate = { kind: 'pass' } | { kind: 'redirect'; location: string } | { kind: 'page'; page: GatePage };

const cache = new TtlCache(2000);
export const clearGateCache = () => cache.clear();

function lookup(host: string): Promise<Resolved | null> {
  return cache.get(host, 15_000, async () => {
    const { status, body } = await storeFetch(host, `/resolve?host=${encodeURIComponent(host)}`);
    if (status === 200 && body) return body as Resolved;
    if (status === 404) return null;
    throw new StoreApiError(status, body);
  });
}

export async function gate(visitor: VisitorHost, pathAndQuery: string): Promise<Gate> {
  let shop: Resolved | null;
  try {
    shop = await lookup(visitor.host);
  } catch (error) {
    console.error(`resolve failed: ${(error as Error).message}`);
    return { kind: 'page', page: 'unavailable' };
  }
  if (!shop) return { kind: 'page', page: 'unknown' };
  if (!shop.is_primary_host && shop.primary_host !== visitor.host) {
    return { kind: 'redirect', location: `${originOf(shop.primary_host, visitor.port)}${pathAndQuery}` };
  }
  if (shop.status === 'DRAFT') return { kind: 'page', page: 'draft' };
  if (shop.status !== 'LIVE') return { kind: 'page', page: 'closed' };
  return { kind: 'pass' };
}

const PAGES: Record<GatePage, { status: number; title: string; text: string }> = {
  unknown: { status: 404, title: 'Shop not found', text: 'There is no shop at this address. Please check the link.' },
  draft: { status: 503, title: 'Coming soon', text: 'This shop is getting ready. Please come back soon.' },
  closed: { status: 503, title: 'Temporarily closed', text: 'This shop is not taking orders right now. Please check back later.' },
  unavailable: { status: 503, title: 'Be right back', text: 'We cannot open the shop right now. Please try again in a minute.' },
};

/** A complete page with no dependency on the shop's data or on any script */
export function gatePage(page: GatePage): { status: number; headers: Record<string, string>; body: string } {
  const { status, title, text } = PAGES[page];
  const headers: Record<string, string> = {
    'content-type': 'text/html; charset=utf-8',
    'x-robots-tag': 'noindex',
    'cache-control': 'no-store',
  };
  if (status === 503) headers['retry-after'] = page === 'unavailable' ? '60' : '3600';
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f7f7f5;color:#171717;padding:16px;text-align:center}h1{font-size:1.6rem;margin:0 0 .5rem}p{margin:0;color:#555;max-width:28rem;line-height:1.5}</style></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
  return { status, headers, body };
}
