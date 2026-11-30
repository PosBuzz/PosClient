import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Listing } from '@/components/Listing';
import { env } from '@/lib/env';
import { listingParams, type Search } from '@/lib/listing';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';
import { categoryPath, tagPath } from '@/lib/slug';

type Props = { searchParams: Promise<Search> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = listingParams(await searchParams);
  return pageMetadata(
    await getShop(),
    // Search results and re-ordered or later pages are not pages of their own for a search engine
    { title: params.q ? 'Search' : 'All products', path: '/products', noindex: Boolean(params.q || params.cursor || params.sort !== 'newest') },
    env().noindex,
  );
}

export default async function Products({ searchParams }: Props) {
  const search = await searchParams;
  // A menu written as /products?category=… lands on the category's own address
  if (typeof search.category === 'string' && search.category) redirect(categoryPath(search.category));
  if (typeof search.tag === 'string' && search.tag) redirect(tagPath(search.tag));
  const { host } = await getShop();
  return <Listing host={host} title="All products" path="/products" params={listingParams(search)} />;
}
