import type { Metadata } from 'next';
import { HomeSections } from '@/components/Sections';
import { env } from '@/lib/env';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata(await getShop(), { path: '/' }, env().noindex);
}

export default async function Home() {
  return <HomeSections shop={await getShop()} />;
}
