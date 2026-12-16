import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getConfig, getResolved } from './api';
import type { StoreConfig } from './contract';
import { originOf, parseHost } from './host';
import { env } from './env';
import { isPreviewToken, PREVIEW_HEADER } from './preview';
import { buildSite, type Site } from './site';
import { trackingConfig, type TrackingConfig } from './tracking';

export interface Shop {
  host: string;
  origin: string;
  config: StoreConfig;
  site: Site;
  /** Showing the unpublished draft to someone with the preview link */
  preview: boolean;
  /** False only in a preview of a shop that is not live: its catalogue does not answer yet */
  catalogOpen: boolean;
  /** Nothing on this site may be indexed: staging, the owner's switch, or a preview */
  noindex: boolean;
  /** Google Search Console's verification code */
  googleVerification: string | null;
  /** Whether to describe the shop to search engines as a LocalBusiness */
  localBusiness: boolean;
  /** The ad and analytics tags the shop switched on; null in a preview */
  tracking: TrackingConfig | null;
}

/**
 * The shop of the current request. It comes from the `Host` header our proxy passes through and from nowhere else: no path,
 * query or body can name a shop.
 */
export const getShop = cache(async (): Promise<Shop> => {
  const incoming = await headers();
  const visitor = parseHost(incoming.get('host'));
  if (!visitor) notFound();
  const token = incoming.get(PREVIEW_HEADER);
  const [resolved, config] = await Promise.all([
    getResolved(visitor.host, isPreviewToken(token) ? token : undefined),
    getConfig(visitor.host),
  ]);
  const preview = resolved?.preview === true;
  if (!resolved || !config || (resolved.status !== 'LIVE' && !preview)) notFound();
  return {
    host: visitor.host,
    origin: originOf(visitor.host, visitor.port),
    config,
    site: buildSite(resolved, config),
    preview,
    catalogOpen: resolved.status === 'LIVE',
    noindex: env().noindex || resolved.seo?.indexable === false,
    googleVerification: resolved.seo?.search_console_token ?? null,
    localBusiness: resolved.seo?.local_business === true,
    tracking: preview ? null : trackingConfig(resolved.tracking),
  };
});
