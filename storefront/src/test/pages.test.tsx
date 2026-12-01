import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CategoryPage from '@/app/(shop)/categories/[slug]/page';
import CheckoutPage, { generateMetadata as checkoutMeta } from '@/app/(shop)/checkout/page';
import ProductPage, { generateMetadata as productMeta } from '@/app/(shop)/products/[slug]/page';
import Products, { generateMetadata as productsMeta } from '@/app/(shop)/products/page';
import { CartProvider } from '@/components/CartProvider';
import { Listing } from '@/components/Listing';
import { responseCache } from '@/lib/api';
import { listingParams } from '@/lib/listing';
import { apiPath, config, fakeFetch, image, json, product, resolved, stock, type Call } from './fixtures';

let host = 'demo.localhost:3003';
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host }) }));
vi.mock('next/navigation', () => {
  const stop = (what: string) => {
    throw new Error(what);
  };
  return {
    notFound: () => stop('NOT_FOUND'),
    redirect: (to: string) => stop(`REDIRECT ${to}`),
    permanentRedirect: (to: string) => stop(`PERMANENT ${to}`),
    useRouter: () => ({ push: () => {} }),
    usePathname: () => '/',
  };
});

const category = { id: 1, slug: 'শাড়ি', name: 'শাড়ি', cover: null, product_count: 1, position: 0 };
const card = { ...product, stock: stock('FEW_LEFT', 3), image: image(4) };
let page: { items: unknown[]; next_cursor: string | null };

const api = (call: Call) => {
  const path = apiPath(call);
  if (path.startsWith('/resolve')) return json(200, resolved());
  if (path === '/config') return json(200, config);
  if (path === '/categories') return json(200, [category]);
  if (path === '/tags') return json(200, []);
  if (path.startsWith('/products?') || path === '/products') {
    return path.includes('cursor=stale') ? json(400, { message: 'That page link is not valid.' }) : json(200, page);
  }
  if (path === '/products/cotton-panjabi') return json(200, product);
  if (path === '/slug-redirects/product/old') return json(200, { to_slug: 'নতুন' });
  if (path === '/slug-redirects/category/mens') return json(200, { to_slug: 'panjabi' });
  return json(404, { message: 'Not found.' });
};

let calls: Call[];
beforeEach(() => {
  host = 'demo.localhost:3003';
  responseCache.clear();
  page = { items: [card], next_cursor: 'NEXT' };
  calls = fakeFetch(api);
});

const slug = (value: string) => Promise.resolve({ slug: value });
const search = (value: Record<string, string> = {}) => Promise.resolve(value);

describe('product page', () => {
  it('[SF-PAGE-001] a renamed product redirects permanently to the encoded new address', async () => {
    await expect(ProductPage({ params: slug('old') })).rejects.toThrow(`PERMANENT /products/${encodeURIComponent('নতুন')}`);
  });
  it('[SF-PAGE-002] an unknown product is not found', async () => {
    await expect(ProductPage({ params: slug('nope') })).rejects.toThrow('NOT_FOUND');
  });
  it('[SF-PAGE-003] shows the stock label, structured data and its own canonical address', async () => {
    const html = renderToStaticMarkup(<CartProvider>{await ProductPage({ params: slug('cotton-panjabi') })}</CartProvider>);
    expect(html).toContain('In stock');
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain('"@type":"Product"');
    expect((await productMeta({ params: slug('cotton-panjabi') })).alternates?.canonical).toBe('http://demo.localhost:3003/products/cotton-panjabi');
  });
  it('[SF-PAGE-004] a request with no usable host finds no shop', async () => {
    host = '127.0.0.1';
    await expect(ProductPage({ params: slug('cotton-panjabi') })).rejects.toThrow('NOT_FOUND');
    expect(calls).toHaveLength(0);
  });
});

describe('listing pages', () => {
  const render = async (query: Record<string, string> = {}, extra: { category?: string } = {}) =>
    renderToStaticMarkup(await Listing({ host: 'demo.localhost', title: 'All products', path: '/products', params: listingParams(query), ...extra }));

  it('[SF-PAGE-005] shows cards with the server stock label and a next page link that keeps search and order', async () => {
    const html = await render({ q: 'panjabi', sort: 'price_asc' });
    expect(html).toContain('Results for “panjabi”');
    expect(html).toContain('Only 3 left');
    expect(html).toContain('৳1,250 – ৳1,350');
    expect(html).toContain('href="/products?q=panjabi&amp;sort=price_asc&amp;cursor=NEXT"');
    expect(calls.map(apiPath)).toContain('/products?q=panjabi&sort=price_asc');
  });
  it('[SF-PAGE-006] one letter is not searched', async () => {
    expect(await render({ q: 'a' })).toContain('at least 2 characters');
    expect(calls.map(apiPath)).toEqual(['/categories']);
  });
  it('[SF-PAGE-007] a stale page link starts again; an empty result says so', async () => {
    await expect(render({ cursor: 'stale', sort: 'price_desc' })).rejects.toThrow('REDIRECT /products?sort=price_desc');
    page = { items: [], next_cursor: null };
    expect(await render({ q: 'zzz' })).toContain('No products match your search.');
    expect(await render()).toContain('No products here yet.');
  });
  it('[SF-PAGE-008] /products?category= goes to the category address, and searches are not indexed', async () => {
    await expect(Products({ searchParams: search({ category: 'শাড়ি' }) })).rejects.toThrow(`REDIRECT /categories/${encodeURIComponent('শাড়ি')}`);
    await expect(Products({ searchParams: search({ tag: 'eid' }) })).rejects.toThrow('REDIRECT /tags/eid');
    expect((await productsMeta({ searchParams: search({ q: 'x1' }) })).robots).toEqual({ index: false, follow: true });
    expect((await productsMeta({ searchParams: search() })).robots).toEqual({ index: true, follow: true });
  });
  it('[SF-PAGE-009] a Bangla category is found from its encoded segment; a renamed one redirects; others are not found', async () => {
    const element = await CategoryPage({ params: slug(encodeURIComponent('শাড়ি')), searchParams: search() });
    expect(element.props).toMatchObject({ title: 'শাড়ি', category: 'শাড়ি' });
    await expect(CategoryPage({ params: slug('mens'), searchParams: search() })).rejects.toThrow('PERMANENT /categories/panjabi');
    await expect(CategoryPage({ params: slug('nope'), searchParams: search() })).rejects.toThrow('NOT_FOUND');
  });
});

describe('checkout page', () => {
  it('[SF-PAGE-010] is never indexed, and ordering follows the server setting', async () => {
    expect((await checkoutMeta()).robots).toEqual({ index: false, follow: true });
    const view = async () => {
      const element = await CheckoutPage();
      return element.props.children[1].props;
    };
    expect(await view()).toMatchObject({ ordersEnabled: true, paymentMethods: [expect.objectContaining({ method: 'COD', instructions: 'Keep the exact amount.' })] });
    vi.stubEnv('STOREFRONT_ORDERS_ENABLED', 'false');
    expect(await view()).toMatchObject({ ordersEnabled: false });
  });
});
