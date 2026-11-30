// The other half of backend/test/integration/contracts/storefront.contract.int-spec.ts: the storefront's pages are built
// from the answers the real backend recorded, so a renamed or removed field fails on one side or the other.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProductPage from '@/app/(shop)/products/[slug]/page';
import { CartProvider } from '@/components/CartProvider';
import { Listing } from '@/components/Listing';
import { responseCache } from '@/lib/api';
import { publicMessage } from '@/lib/errors';
import { isQuoteResponse } from '@/lib/forward';
import { listingParams } from '@/lib/listing';
import { sitemapXml } from '@/lib/seo';
import { buildSite } from '@/lib/site';
import { apiPath, fakeFetch, json } from './fixtures';

type Answer = { status: number; body: never };
const recorded = JSON.parse(readFileSync(resolve(__dirname, '../../../contracts/storefront/responses.json'), 'utf8')) as Record<string, Answer>;

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'contract-shop.localhost' }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => '/',
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: () => {},
  permanentRedirect: (to: string) => {
    throw new Error(`PERMANENT ${to}`);
  },
}));

const routes: Array<[RegExp, string]> = [
  [/^\/resolve/, 'resolve'],
  [/^\/config$/, 'config'],
  [/^\/categories$/, 'categories'],
  [/^\/tags$/, 'tags'],
  [/^\/products\/cotton-panjabi$/, 'product'],
  [/^\/products\/old-panjabi$/, 'productMissing'],
  [/^\/products(\?|$)/, 'products'],
  [/^\/slug-redirects\/product\/old-panjabi$/, 'slugRedirect'],
];

beforeEach(() => {
  responseCache.clear();
  fakeFetch((call) => {
    const name = routes.find(([pattern]) => pattern.test(apiPath(call)))![1];
    return json(recorded[name].status, recorded[name].body);
  });
});

describe('recorded backend answers', () => {
  it('[SF-CONTRACT-001] the published site and its pictures are understood', () => {
    const site = buildSite(recorded.resolve.body, recorded.config.body);
    expect(site).toMatchObject({ name: 'Contract Shop', tagline: 'For both sides', chat: { whatsapp: '8801700000000' } });
    expect(site.sections[0]).toMatchObject({ type: 'hero', title: 'Hello' });
    expect(site.sections[0].image?.url_template).toContain('{w}');
  });
  it('[SF-CONTRACT-002] a listing renders from the recorded categories and products', async () => {
    const html = renderToStaticMarkup(await Listing({ host: 'contract-shop.localhost', title: 'All', path: '/products', params: listingParams({}) }));
    expect(html).toContain('href="/categories/panjabi"');
    expect(html).toContain('href="/products/cotton-panjabi"');
    expect(html).toContain('৳1,250 – ৳1,350');
    expect(html).toContain('w_640/contract/panjabi');
  });
  it('[SF-CONTRACT-003] the product page renders from the recorded product, and an old address redirects', async () => {
    const html = renderToStaticMarkup(<CartProvider>{await ProductPage({ params: Promise.resolve({ slug: 'cotton-panjabi' }) })}</CartProvider>);
    for (const words of ['Cotton Panjabi', 'Soft cotton.', '৳1,250', 'In stock', 'Size guide', 'href="/tags/eid"']) expect(html).toContain(words);
    await expect(ProductPage({ params: Promise.resolve({ slug: 'old-panjabi' }) })).rejects.toThrow('PERMANENT /products/cotton-panjabi');
  });
  it('[SF-CONTRACT-004] the quote, sitemap and refusal have the shapes the code reads', () => {
    const quote = recorded.quote.body as import('@/lib/contract').QuoteResponse;
    expect(isQuoteResponse(quote)).toBe(true);
    expect(quote.can_order).toBe(false);
    expect(quote.lines.map((line) => [line.available, line.max_qty])).toEqual([
      [true, 20],
      [false, 2],
    ]);
    expect(quote.messages.some((message) => message.kind === 'error' && message.variant_id === quote.lines[1].variant_id)).toBe(true);
    for (const key of ['subtotal', 'discount', 'delivery', 'total'] as const) expect(quote[key]).toMatch(/^\d+\.\d{2}$/);
    expect(publicMessage(400, recorded.quoteRefused.body)).toBe('One of the items is no longer available.');
    expect(sitemapXml('https://x.example', recorded.sitemap.body)).toContain('/products/cotton-panjabi');
  });
});
