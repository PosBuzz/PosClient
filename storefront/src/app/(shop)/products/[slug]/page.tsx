import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { cache } from 'react';
import { JsonLd } from '@/components/JsonLd';
import { ProductGrid } from '@/components/ProductCard';
import { ProductView } from '@/components/ProductView';
import { getProduct, getSlugRedirect } from '@/lib/api';
import { env } from '@/lib/env';
import { getShop } from '@/lib/request';
import { breadcrumbJsonLd, pageMetadata, productJsonLd } from '@/lib/seo';
import { categoryPath, decodeSlug, productPath, tagPath } from '@/lib/slug';
import { messengerLink, whatsappLink } from '@/lib/site';

type Props = { params: Promise<{ slug: string }> };

/** The product of the address; a renamed one redirects, anything else is not found */
const load = cache(async (segment: string) => {
  const shop = await getShop();
  const slug = decodeSlug(segment);
  const product = await getProduct(shop.host, slug);
  if (product) return { shop, product };
  const to = await getSlugRedirect(shop.host, 'product', slug);
  if (to) permanentRedirect(productPath(to));
  notFound();
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shop, product } = await load((await params).slug);
  return pageMetadata(
    shop,
    { title: product.seo.title, description: product.seo.description, path: productPath(product.slug), image: product.images[0] },
    env().noindex,
  );
}

export default async function ProductPageView({ params }: Props) {
  const { shop, product } = await load((await params).slug);
  const trail = [
    { name: 'Home', path: '/' },
    product.category ? { name: product.category.name, path: categoryPath(product.category.slug) } : { name: 'Products', path: '/products' },
    { name: product.name, path: productPath(product.slug) },
  ];
  const { whatsapp, messenger } = shop.site.chat;
  const question = `Hello, which size should I choose for ${product.name}? ${shop.origin}${productPath(product.slug)}`;
  const askLinks = product.ask_for_size
    ? [
        ...(whatsapp ? [{ label: 'Ask for size on WhatsApp', href: whatsappLink(whatsapp, question) }] : []),
        ...(messenger ? [{ label: 'Ask for size on Messenger', href: messengerLink(messenger) }] : []),
      ]
    : [];

  return (
    <div className="wrap py-4">
      <JsonLd data={productJsonLd(product, shop.origin)} />
      <JsonLd data={breadcrumbJsonLd(shop.origin, trail)} />
      <nav aria-label="Breadcrumb" className="text-sm text-neutral-600">
        <ol className="flex flex-wrap gap-x-2">
          {trail.slice(0, -1).map((step) => (
            <li key={step.path} className="flex gap-2">
              <Link href={step.path} className="link">
                {step.name}
              </Link>
              <span aria-hidden>/</span>
            </li>
          ))}
          <li aria-current="page" className="min-w-0">
            {product.name}
          </li>
        </ol>
      </nav>

      <ProductView key={product.id} product={product} askLinks={askLinks} />

      <div className="mt-10 grid gap-8 md:grid-cols-2">
        {product.description && (
          <section>
            <h2 className="text-lg font-semibold">Description</h2>
            <p className="mt-2 whitespace-pre-line leading-relaxed text-neutral-700">{product.description}</p>
          </section>
        )}
        {product.size_chart && (
          <section id="size-guide">
            <h2 className="text-lg font-semibold">Size guide</h2>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    {product.size_chart.cols.map((column, index) => (
                      <th key={index} scope="col" className="border border-neutral-300 bg-neutral-100 px-3 py-2 text-left">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {product.size_chart.rows.map((row, index) => (
                    <tr key={index}>
                      {row.map((cell, at) => (
                        <td key={at} className="border border-neutral-300 px-3 py-2">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {product.tags.length > 0 && (
        <ul className="mt-6 flex flex-wrap gap-2" aria-label="Tags">
          {product.tags.map((tag) => (
            <li key={tag.slug}>
              <Link href={tagPath(tag.slug)} className="card inline-block border border-neutral-300 px-3 py-1 text-sm">
                {tag.name}
              </Link>
            </li>
          ))}
        </ul>
      )}

      {product.goes_well_with.length > 0 && (
        <section className="mt-10">
          <h2 className="text-lg font-semibold">{product.goes_well_with_source === 'auto' ? 'You may also like' : 'Goes well with'}</h2>
          <ProductGrid products={product.goes_well_with} />
        </section>
      )}
    </div>
  );
}
