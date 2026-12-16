import type { Metadata } from 'next';
import { env } from '@/lib/env';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';
import { messengerLink, whatsappLink } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  const shop = await getShop();
  return pageMetadata(shop, { title: shop.site.about.title || 'About us', description: shop.site.about.body, path: '/about' }, env().noindex);
}

export default async function About() {
  const { site } = await getShop();
  const { whatsapp, messenger } = site.chat;
  return (
    <article className="wrap max-w-2xl py-8">
      <h1 className="text-2xl font-bold">{site.about.title || 'About us'}</h1>
      <p className="mt-4 whitespace-pre-line leading-relaxed text-neutral-700">{site.about.body || site.tagline || `Welcome to ${site.name}.`}</p>
      {(whatsapp || messenger) && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">Contact us</h2>
          <div className="mt-3 flex flex-wrap gap-3">
            {whatsapp && (
              <a href={whatsappLink(whatsapp)} rel="noopener" className="btn btn-primary">
                WhatsApp
              </a>
            )}
            {messenger && (
              <a href={messengerLink(messenger)} rel="noopener" className="btn btn-outline">
                Messenger
              </a>
            )}
          </div>
        </section>
      )}
    </article>
  );
}
