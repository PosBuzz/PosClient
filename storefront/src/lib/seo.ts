import type { Metadata } from 'next';
import type { Image, ProductDetail, SitemapData } from './contract';
import { imageAt } from './images';
import type { Shop } from './request';
import { categoryPath, productPath, tagPath } from './slug';

export const clip = (value: string, max: number) => {
  const flat = value.replace(/\s+/g, ' ').trim();
  const letters = Array.from(flat);
  return letters.length <= max ? flat : `${letters.slice(0, max - 1).join('').trimEnd()}…`;
};

/** Title, description, canonical, Open Graph and robots for one page (PLAN 11) */
export function pageMetadata(
  shop: Shop,
  page: { title?: string; description?: string; path: string; image?: Image | null; noindex?: boolean },
  noindexAll = false,
): Metadata {
  const { site, origin } = shop;
  const hidden = noindexAll || shop.noindex;
  const home = !page.title;
  const title = home ? site.seo.title || site.name : `${clip(page.title!, 60)} | ${site.name}`;
  const description = clip(page.description || site.seo.description || site.tagline || `Shop online at ${site.name}.`, 160);
  const picture = page.image ?? site.seo.image;
  const images = picture ? [{ url: imageAt(picture, 1200), alt: picture.alt ?? site.name }] : undefined;
  const url = `${origin}${page.path}`;
  return {
    metadataBase: new URL(origin),
    title,
    description,
    alternates: { canonical: url },
    robots: hidden || page.noindex ? { index: false, follow: !hidden } : { index: true, follow: true },
    verification: shop.googleVerification ? { google: shop.googleVerification } : undefined,
    openGraph: { type: 'website', title, description, url, siteName: site.name, images },
    twitter: { card: images ? 'summary_large_image' : 'summary', title, description, images: images?.map((image) => image.url) },
    icons: { icon: '/icon.svg' },
    manifest: '/manifest.webmanifest',
  };
}

const AVAILABILITY = { IN_STOCK: 'InStock', FEW_LEFT: 'LimitedAvailability', OUT_OF_STOCK: 'OutOfStock' } as const;

export function productJsonLd(product: ProductDetail, origin: string) {
  const url = `${origin}${productPath(product.slug)}`;
  const offer = {
    priceCurrency: 'BDT',
    availability: `https://schema.org/${AVAILABILITY[product.stock.status]}`,
    url,
  };
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: clip(product.description || product.seo.description || product.name, 5000),
    image: product.images.map((image) => imageAt(image, 1200)),
    offers:
      product.price_from === product.price_to
        ? { '@type': 'Offer', price: product.price_from, ...offer }
        : {
            '@type': 'AggregateOffer',
            lowPrice: product.price_from,
            highPrice: product.price_to,
            offerCount: product.variants.length,
            ...offer,
          },
  };
}

export function breadcrumbJsonLd(origin: string, trail: Array<{ name: string; path: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((step, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: step.name,
      item: `${origin}${step.path}`,
    })),
  };
}

/**
 * The shop as a LocalBusiness (PLAN 11), only when the owner agreed; null without an address, which is what makes it
 * local. The API sends the address and phone only then.
 */
export function localBusinessJsonLd(shop: Shop) {
  const business = shop.config.business;
  if (!shop.localBusiness || !business?.address?.trim()) return null;
  const { site, origin } = shop;
  const logo = site.logo?.src;
  return {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: site.name,
    url: `${origin}/`,
    address: business.address.trim(),
    ...(business.phone?.trim() ? { telephone: business.phone.trim() } : {}),
    ...(logo ? { image: logo } : {}),
    ...(site.chat.messenger ? { sameAs: [`https://m.me/${site.chat.messenger}`] } : {}),
  };
}

/** JSON for a `<script type="application/ld+json">`: no text in it can close the tag */
export const jsonLdText = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const xml = (value: string) =>
  value.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

export function sitemapXml(origin: string, data: SitemapData, extraPaths: string[] = []): string {
  const entry = (path: string, updated?: string) =>
    `<url><loc>${xml(`${origin}${path}`)}</loc>${updated ? `<lastmod>${xml(updated)}</lastmod>` : ''}</url>`;
  const urls = [
    ...['/', '/products', ...extraPaths].map((path) => entry(path)),
    ...data.categories.map((row) => entry(categoryPath(row.slug), row.updated_at)),
    ...data.tags.map((row) => entry(tagPath(row.slug), row.updated_at)),
    ...data.products.map((row) => entry(productPath(row.slug), row.updated_at)),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>\n`;
}

/**
 * A staging copy is closed to crawlers. A shop whose owner switched search engines off stays crawlable, so that they can
 * read the `noindex` on its pages and drop them, but gets no sitemap.
 */
export function robotsTxt(origin: string, noindexAll: boolean, withSitemap = true): string {
  if (noindexAll) return 'User-agent: *\nDisallow: /\n';
  const rules = 'User-agent: *\nDisallow: /checkout\nDisallow: /track\nDisallow: /pay/\nDisallow: /api/\n';
  return withSitemap ? `${rules}\nSitemap: ${origin}/sitemap.xml\n` : rules;
}
