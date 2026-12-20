import { vi } from 'vitest';
import type { ProductDetail, QuoteResponse, Resolved, StockInfo, StoreConfig } from '@/lib/contract';

export const HOST = 'demo.localhost';
export const SECRET = 'dev-store-internal-secret-not-for-production';

export const image = (id: number) => ({
  id,
  alt: `Picture ${id}`,
  width: 800,
  height: 1000,
  url: `https://res.cloudinary.com/demo/image/upload/w_1200/p${id}`,
  url_template: `https://res.cloudinary.com/demo/image/upload/w_{w}/p${id}`,
});

export const stock = (status: StockInfo['status'], max: number, label?: string): StockInfo => ({
  status,
  label: label ?? { IN_STOCK: 'In stock', FEW_LEFT: `Only ${max} left`, OUT_OF_STOCK: 'Out of stock' }[status],
  left: status === 'FEW_LEFT' ? max : null,
  max_per_order: max,
});

export const config: StoreConfig = {
  shop_name: 'Demo Shop',
  logo: null,
  business: null,
  status: 'LIVE',
  currency: 'BDT',
  delivery: { inside_dhaka: 80, outside_dhaka: 130, free_over: 3000, free_over_scope: 'ALL', few_left_threshold: 5 },
  payment_methods: [{ method: 'COD', instructions: 'Keep the exact amount.' }],
};

export const resolved = (over: Partial<Resolved> = {}): Resolved => ({
  shop_id: 7,
  host: HOST,
  primary_host: HOST,
  is_primary_host: true,
  status: 'LIVE',
  currency: 'BDT',
  preview: false,
  tracking: null,
  seo: { indexable: true, search_console_token: null, local_business: false },
  published_version: null,
  ...over,
});

export const product: ProductDetail = {
  id: 1,
  slug: 'cotton-panjabi',
  name: 'Cotton Panjabi',
  category: { slug: 'panjabi', name: 'Panjabi' },
  price_from: '1250.00',
  price_to: '1350.00',
  image: image(1),
  stock: stock('IN_STOCK', 20),
  has_variants: true,
  description: 'Soft cotton.',
  seo: { title: 'Cotton Panjabi', description: 'Soft cotton panjabi.' },
  images: [{ ...image(1), position: 0, variant_id: null }],
  variants: [
    { id: 11, name: 'M', sku: 'P-M', price: '1250.00', stock: stock('IN_STOCK', 20), image: null },
    { id: 12, name: 'L', sku: 'P-L', price: '1350.00', stock: stock('FEW_LEFT', 2), image: image(2) },
    { id: 13, name: 'XL', sku: null, price: '1350.00', stock: stock('OUT_OF_STOCK', 0), image: null },
  ],
  size_chart: null,
  ask_for_size: false,
  tags: [],
  goes_well_with: [],
  updated_at: '2026-11-30T10:00:00.000Z',
};

export const quote = (over: Partial<QuoteResponse> = {}): QuoteResponse => ({
  lines: [
    {
      variant_id: 11,
      product_slug: 'cotton-panjabi',
      product_name: 'Cotton Panjabi',
      variant_name: 'M',
      image: null,
      unit_price: '1250.00',
      qty: 2,
      // Includes tax: not 2 × 1250, and the page must not work it out itself
      line_total: '2625.00',
      available: true,
      max_qty: 20,
    },
  ],
  subtotal: '2625.00',
  discount: '0.00',
  discount_label: null,
  promo_code: null,
  delivery: '80.00',
  delivery_free: false,
  total: '2705.00',
  currency: 'BDT',
  can_order: true,
  messages: [{ kind: 'info', text: 'Item totals include ৳125 tax.' }],
  ...over,
});

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Replaces `fetch`; `answer` decides what each call gets. Returns the calls made. */
export function fakeFetch(answer: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

/** The store API's path of a call, without origin and prefix */
export const apiPath = (call: Call) => call.url.replace(/^.*\/api\/v1\/public\/store/, '');

/** The parts of a `Shop` that come from the resolve answer, as a live public shop has them */
export const publicShop = { preview: false, catalogOpen: true, noindex: false, googleVerification: null, localBusiness: false, tracking: null };
