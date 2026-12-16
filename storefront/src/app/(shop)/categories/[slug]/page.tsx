import type { Metadata } from 'next';
import { Listing } from '@/components/Listing';
import { findCollection } from '@/lib/collection';
import { env } from '@/lib/env';
import { listingParams, type Search } from '@/lib/listing';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';
import { categoryPath } from '@/lib/slug';

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Search> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const shop = await getShop();
  const item = await findCollection(shop.host, 'category', (await params).slug);
  const query = listingParams(await searchParams);
  return pageMetadata(
    shop,
    {
      title: item.name,
      description: `${item.name} from ${shop.site.name}.`,
      path: categoryPath(item.slug),
      image: item.cover,
      noindex: Boolean(query.q || query.cursor || query.sort !== 'newest'),
    },
    env().noindex,
  );
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { host } = await getShop();
  const item = await findCollection(host, 'category', (await params).slug);
  const query = listingParams(await searchParams);
  return <Listing host={host} title={item.name} path={categoryPath(item.slug)} category={item.slug} params={{ ...query, q: '', search: undefined }} />;
}
