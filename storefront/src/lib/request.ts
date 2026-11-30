import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getConfig, getResolved } from './api';
import type { StoreConfig } from './contract';
import { originOf, parseHost } from './host';
import { buildSite, type Site } from './site';

export interface Shop {
  host: string;
  origin: string;
  config: StoreConfig;
  site: Site;
}

/**
 * The shop of the current request. It comes from the `Host` header our proxy passes through and from nowhere else: no path,
 * query or body can name a shop.
 */
export const getShop = cache(async (): Promise<Shop> => {
  const visitor = parseHost((await headers()).get('host'));
  if (!visitor) notFound();
  const [resolved, config] = await Promise.all([getResolved(visitor.host), getConfig(visitor.host)]);
  if (!resolved || !config || resolved.status !== 'LIVE') notFound();
  return { host: visitor.host, origin: originOf(visitor.host, visitor.port), config, site: buildSite(resolved, config) };
});
