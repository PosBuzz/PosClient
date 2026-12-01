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
import { isOrderResponse, isQuoteResponse } from '@/lib/forward';
import { listingParams } from '@/lib/listing';
import { sitemapXml } from '@/lib/seo';
import { buildSite } from '@/lib/site';
import { parseOrderRequest } from '@/lib/requests';
import { trackOrder } from '@/lib/track';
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
  [/^\/orders\/track\?order=W-1001&phone=01712000001$/, 'track'],
  [/^\/orders\/track\?order=W-1001&phone=01799999999$/, 'trackMissing'],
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
  it('[SF-CONTRACT-005] a placed order, its replay and its refusals have the shapes the checkout reads', () => {
    const order = recorded.order.body as import('@/lib/contract').OrderResponse;
    expect(recorded.order.status).toBe(201);
    expect(isOrderResponse(order)).toBe(true);
    expect(order).toMatchObject({ order_number: 'W-1001', status: 'PENDING', payment_method: 'COD', replayed: false, invoice_url: null });
    expect(order.cod_amount).toBe(order.total);
    for (const key of ['subtotal', 'discount', 'delivery', 'total', 'cod_amount'] as const) expect(order[key]).toMatch(/^\d+\.\d{2}$/);
    expect(recorded.orderReplay.status).toBe(200);
    expect(recorded.orderReplay.body).toMatchObject({ order_number: 'W-1001', replayed: true });
    // What the form sends is accepted by the API as recorded: the same fields, nothing else
    expect(parseOrderRequest({ idempotency_key: 'contract-order-key-0001', items: [{ variant_id: 1, qty: 2 }], customer: { name: 'Rina Akter', phone: '01712000001' }, address: { line: 'House 5, Road 3, Dhanmondi', area: 'INSIDE_DHAKA' }, consent: { terms: true } }).ok).toBe(true);
    expect(recorded.orderStock.status).toBe(409);
    expect(publicMessage(409, recorded.orderStock.body)).toBe('Only 2 left of Cotton Panjabi (L). Please update your cart.');
    expect(recorded.orderRefused.status).toBe(400);
  });
  it('[SF-CONTRACT-006] the recorded tracking answer is understood, and a miss is the API\'s own sentence', async () => {
    const found = await trackOrder('contract-shop.localhost', 'W-1001', '01712000001', null);
    expect(found).toMatchObject({ kind: 'found', order: { order_number: 'W-1001', status: 'PLACED', status_label: 'We received your order', address_summary: 'Inside Dhaka, Dhaka' } });
    const text = JSON.stringify(recorded.track.body);
    for (const never of ['01712000001', 'Dhanmondi', 'Road 3', 'gate', 'consumer', 'branch']) expect(text).not.toContain(never);
    expect(await trackOrder('contract-shop.localhost', 'W-1001', '01799999999', null)).toEqual({
      kind: 'refused',
      message: 'We could not find that order. Check the number and phone.',
    });
  });
});
