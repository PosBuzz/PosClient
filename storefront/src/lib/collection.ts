import { notFound, permanentRedirect } from 'next/navigation';
import { getCategories, getSlugRedirect, getTags } from './api';
import type { Collection } from './contract';
import { categoryPath, decodeSlug, tagPath } from './slug';

/** The category or tag behind a path segment; a renamed one redirects to its new address, anything else is not found */
export async function findCollection(host: string, kind: 'category' | 'tag', segment: string): Promise<Collection> {
  const slug = decodeSlug(segment);
  const all = await (kind === 'category' ? getCategories(host) : getTags(host));
  const found = all.find((item) => item.slug === slug);
  if (found) return found;
  const to = await getSlugRedirect(host, kind, slug);
  if (to) permanentRedirect(kind === 'category' ? categoryPath(to) : tagPath(to));
  notFound();
}
