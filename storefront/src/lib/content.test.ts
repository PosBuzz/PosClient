import { describe, expect, it } from 'vitest';
import { config, image, product, resolved, publicShop } from '@/test/fixtures';
import type { Shop } from './request';
import { breadcrumbJsonLd, clip, jsonLdText, pageMetadata, productJsonLd, robotsTxt, sitemapXml } from './seo';
import { buildSite, safeHref, textOn, whatsappLink, messengerLink } from './site';

const version = (data: unknown, media = {}) => resolved({ published_version: { id: 1, published_at: null, data, media } });

describe('published site content', () => {
  it('[SF-SITE-001] a shop with nothing published gets its name, a plain look and a basic menu', () => {
    const site = buildSite(resolved(), config);
    expect(site).toMatchObject({
      name: 'Demo Shop',
      logo: null,
      sections: [],
      showSearch: true,
      menu: [{ label: 'Home', href: '/' }, { label: 'Shop', href: '/products' }],
      chat: { whatsapp: null, messenger: null },
    });
    expect(site.theme).toMatchObject({ primary: '#111827', accent: '#2563eb', font: 'sans', preset: 'classic' });
  });
  it('[SF-SITE-002] keeps enabled sections of known types, with pictures from the media map', () => {
    const site = buildSite(
      version(
        {
          home: {
            sections: [
              { id: 'a', type: 'hero', settings: { title: ' Eid ', media_id: 5, button_href: '/products', button_label: 'Go' } },
              { id: 'b', type: 'products', enabled: false, settings: {} },
              { id: 'c', type: 'video', settings: {} },
              { id: 'd', type: 'products', settings: { limit: 500, category: 'panjabi' } },
              { id: 'e', type: 'text', settings: { text: 'Hello', media_id: 99, href: 'javascript:alert(1)' } },
              null,
            ],
          },
        },
        { 5: image(5) },
      ),
      config,
    );
    expect(site.sections.map((section) => section.id)).toEqual(['a', 'd', 'e']);
    expect(site.sections[0]).toMatchObject({ title: 'Eid', href: '/products', buttonLabel: 'Go', image: { id: 5 } });
    expect(site.sections[1]).toMatchObject({ limit: 8, category: 'panjabi' });
    expect(site.sections[2]).toMatchObject({ body: 'Hello', image: null, href: null });
  });
  it.each(['javascript:alert(1)', 'JAVASCRIPT:x', 'data:text/html,x', '//evil.example', '/\\evil.example', 'products', '', 42, '/a b'])(
    '[SF-SITE-003] drops the link %j',
    (href) => expect(safeHref(href)).toBeNull(),
  );
  it('[SF-SITE-004] keeps site paths and http(s) links, and drops bad menu entries', () => {
    expect(safeHref('/')).toBe('/');
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    const site = buildSite(version({ menu: [{ label: 'Ok', href: '/ok' }, { label: '', href: '/x' }, { label: 'Bad', href: 'javascript:1' }] }), config);
    expect(site.menu).toEqual([{ label: 'Ok', href: '/ok' }]);
  });
  it('[SF-SITE-005] chat numbers and pages are reduced to what a chat link needs', () => {
    const chat = (whatsapp: string, messenger_page: string) => buildSite(version({ chat: { whatsapp, messenger_page } }), config).chat;
    expect(chat('+8801700000000', 'https://www.facebook.com/my.shop/')).toEqual({ whatsapp: '8801700000000', messenger: 'my.shop' });
    expect(chat('123', 'bad page/../x')).toEqual({ whatsapp: null, messenger: null });
    expect(whatsappLink('88017', 'a & b')).toBe('https://wa.me/88017?text=a%20%26%20b');
    expect(messengerLink('my.shop')).toBe('https://m.me/my.shop');
  });
  it('[SF-SITE-006] text on a theme colour stays readable, and a bad colour is ignored', () => {
    expect(textOn('#000000')).toBe('#ffffff');
    expect(textOn('#ffffff')).toBe('#111111');
    expect(textOn('#ffd400')).toBe('#111111');
    expect(textOn('#7a1f3d')).toBe('#ffffff');
    const theme = buildSite(version({ theme: { primary_color: 'red;}body{', font: 'comic', preset: 'modern' } }), config).theme;
    expect(theme).toMatchObject({ primary: '#111827', font: 'sans', preset: 'modern' });
  });
  it('[SF-SITE-007] the site logo wins over the company logo', () => {
    const withLogo = { ...config, logo: 'https://res.cloudinary.com/x/logo.png' };
    expect(buildSite(resolved(), withLogo).logo?.src).toBe(withLogo.logo);
    expect(buildSite(version({ site: { logo_media_id: 3 } }, { 3: image(3) }), withLogo).logo?.src).toContain('w_320/p3');
  });
});

const shop: Shop = {
  ...publicShop,
  host: 'demo.localhost',
  origin: 'http://demo.localhost:3003',
  config,
  site: { ...buildSite(resolved(), config), seo: { title: 'Demo: clothes', description: 'We sell clothes.', image: image(9) } },
};

describe('search engines', () => {
  it('[SF-SEO-001] the home page takes the site title; other pages are "title | shop" with a canonical on this host', () => {
    expect(pageMetadata(shop, { path: '/' })).toMatchObject({ title: 'Demo: clothes', description: 'We sell clothes.' });
    const page = pageMetadata(shop, { title: 'Panjabi', description: 'x '.repeat(200), path: '/categories/panjabi' });
    expect(page.title).toBe('Panjabi | Demo Shop');
    expect(String(page.description).length).toBeLessThanOrEqual(160);
    expect(page.alternates?.canonical).toBe('http://demo.localhost:3003/categories/panjabi');
    expect(page.robots).toEqual({ index: true, follow: true });
    expect(page.openGraph?.images).toEqual([{ url: expect.stringContaining('w_1200/p9'), alt: 'Picture 9' }]);
  });
  it('[SF-SEO-002] noindex for one page keeps following links; noindex for the copy does not', () => {
    expect(pageMetadata(shop, { path: '/', noindex: true }).robots).toEqual({ index: false, follow: true });
    expect(pageMetadata(shop, { path: '/' }, true).robots).toEqual({ index: false, follow: false });
  });
  it('[SF-SEO-003] product data carries BDT prices and availability from the API', () => {
    expect(productJsonLd(product, shop.origin).offers).toMatchObject({
      '@type': 'AggregateOffer', lowPrice: '1250.00', highPrice: '1350.00', priceCurrency: 'BDT', availability: 'https://schema.org/InStock', offerCount: 3,
    });
    const single = productJsonLd({ ...product, price_to: '1250.00', stock: { ...product.stock, status: 'OUT_OF_STOCK' } }, shop.origin);
    expect(single.offers).toMatchObject({ '@type': 'Offer', price: '1250.00', availability: 'https://schema.org/OutOfStock' });
    expect(breadcrumbJsonLd(shop.origin, [{ name: 'Home', path: '/' }]).itemListElement[0]).toMatchObject({ position: 1, item: 'http://demo.localhost:3003/' });
  });
  it('[SF-SEO-004] shop text cannot close the JSON-LD tag', () => {
    const text = jsonLdText({ name: '</script><script>alert(1)</script>' });
    expect(text).not.toContain('<');
    expect(JSON.parse(text).name).toBe('</script><script>alert(1)</script>');
  });
  it('[SF-SEO-005] the sitemap lists every page with encoded slugs and escaped XML', () => {
    const xml = sitemapXml('https://a.example', {
      products: [{ slug: 'শাড়ি&', updated_at: '2026-01-01T00:00:00.000Z' }],
      categories: [{ slug: 'c', updated_at: '2026-01-02T00:00:00.000Z' }],
      tags: [{ slug: 't', updated_at: '2026-01-03T00:00:00.000Z' }],
    }, ['/about']);
    for (const path of ['/', '/products', '/about', '/categories/c', '/tags/t', `/products/${encodeURIComponent('শাড়ি&')}`]) {
      expect(xml).toContain(`<loc>https://a.example${path}</loc>`);
    }
    expect(xml).toContain('<lastmod>2026-01-01T00:00:00.000Z</lastmod>');
    expect(xml).not.toContain('/checkout');
  });
  it('[SF-SEO-006] robots.txt blocks checkout, tracking and the API, or everything on a staging copy', () => {
    const robots = robotsTxt('https://a.example', false);
    for (const line of ['Disallow: /checkout', 'Disallow: /track', 'Disallow: /api/', 'Sitemap: https://a.example/sitemap.xml']) expect(robots).toContain(line);
    expect(robotsTxt('https://a.example', true)).toBe('User-agent: *\nDisallow: /\n');
  });
  it('[SF-SEO-008] a shop that is hidden from search engines is noindex on every page; the Google code is on the page when set', () => {
    const hidden = pageMetadata({ ...shop, noindex: true }, { path: '/' });
    expect(hidden.robots).toEqual({ index: false, follow: false });
    expect(hidden.verification).toBeUndefined();
    expect(pageMetadata({ ...shop, googleVerification: 'abc123_code-XYZ' }, { path: '/' }).verification).toEqual({ google: 'abc123_code-XYZ' });
  });
  it('[SF-SEO-009] a shop that switched search engines off stays crawlable for the noindex, without a sitemap', () => {
    const robots = robotsTxt('https://a.example', false, false);
    expect(robots).not.toContain('Sitemap');
    expect(robots).not.toContain('Disallow: /\n');
    expect(robots).toContain('Disallow: /checkout');
  });
  it('[SF-SEO-007] clipping counts characters, not bytes, and ends with an ellipsis', () => {
    expect(clip('  a \n b ', 10)).toBe('a b');
    expect(clip('abcdefgh', 5)).toBe('abcd…');
  });
});
