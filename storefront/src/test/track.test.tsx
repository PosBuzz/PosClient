import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Track, { generateMetadata as trackMeta } from '@/app/(shop)/track/page';
import { responseCache } from '@/lib/api';
import type { TrackResponse } from '@/lib/contract';
import { trackOrder } from '@/lib/track';
import { apiPath, config, fakeFetch, json, resolved, type Call } from './fixtures';

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'demo.localhost:3003', 'x-real-ip': '203.0.113.7' }) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

const order: TrackResponse = {
  order_number: 'W-1042',
  placed_at: '2026-01-01T06:00:00.000Z',
  status: 'OUT_FOR_DELIVERY',
  status_label: 'Out for delivery',
  lines: [{ product_name: 'Cotton Panjabi', variant_name: 'M', qty: 2, unit_price: '1250.00', line_total: '2625.00', image: null }],
  subtotal: '2625.00',
  discount: '0.00',
  delivery: '80.00',
  total: '2705.00',
  payment_label: 'Cash on delivery: pay ৳2,705 when it arrives',
  address_summary: 'Inside Dhaka, Dhaka',
  can_pay_online: false,
  payment_checking: false,
  timeline: [
    { status: 'PLACED', label: 'We received your order', at: '2026-01-01T06:00:00.000Z' },
    { status: 'OUT_FOR_DELIVERY', label: 'Out for delivery', at: '2026-01-02T06:00:00.000Z' },
  ],
};

let tracked: Call[];
function serve(answer: (call: Call) => Response) {
  tracked = [];
  fakeFetch((call) => {
    const path = apiPath(call);
    if (path.startsWith('/resolve')) return json(200, resolved());
    if (path === '/config') return json(200, config);
    tracked.push(call);
    return answer(call);
  });
}
const search = (query: Record<string, string> = {}) => Promise.resolve(query);

beforeEach(() => {
  responseCache.clear();
  vi.unstubAllEnvs();
});

describe('order tracking', () => {
  it('[SF-TRACK-001] a number and phone are looked up on the API for this host, with the visitor address, and the order is shown', async () => {
    vi.stubEnv('STOREFRONT_CLIENT_IP_HEADER', 'x-real-ip');
    serve(() => json(200, order));
    const html = renderToStaticMarkup(await Track({ searchParams: search({ order: 'w-1042', phone: '+880 1712-345678' }) }));
    expect(tracked).toHaveLength(1);
    expect(apiPath(tracked[0])).toBe('/orders/track?order=W-1042&phone=01712345678');
    expect(tracked[0].headers['x-store-host']).toBe('demo.localhost');
    expect(tracked[0].headers['x-forwarded-for']).toBe('203.0.113.7');
    for (const words of ['Order W-1042', 'Out for delivery', 'Cotton Panjabi', '৳2,705', 'Cash on delivery: pay ৳2,705 when it arrives', 'Inside Dhaka, Dhaka', 'We received your order']) {
      expect(html).toContain(words);
    }
    // Nothing the API did not send: no phone, no street
    expect(html).not.toContain('01712345678</');
  });

  it('[SF-TRACK-002] without a search it shows only the form and calls nothing', async () => {
    serve(() => json(200, order));
    const html = renderToStaticMarkup(await Track({ searchParams: search() }));
    expect(tracked).toHaveLength(0);
    expect(html).toContain('Find my order');
    expect(html).toContain('action="/track"');
    expect(html).toContain('method="get"');
  });

  it('[SF-TRACK-003] a number or phone that cannot be right never reaches the API; the API\'s own 404 and 429 words are shown, framework text never', async () => {
    serve(() => json(200, order));
    for (const query of [{ order: 'SAL-20261201-0001', phone: '01712345678' }, { order: 'W-1', phone: 'abc' }, { order: '', phone: '01712345678' }]) {
      const html = renderToStaticMarkup(await Track({ searchParams: search(query) }));
      expect(html).toContain('We could not find that order. Check the number and phone.');
    }
    expect(tracked).toHaveLength(0);
    serve(() => json(404, { message: 'We could not find that order. Check the number and phone.' }));
    expect(await trackOrder('demo.localhost', 'W-9', '01712345678', null)).toEqual({ kind: 'refused', message: 'We could not find that order. Check the number and phone.' });
    serve(() => json(429, { message: 'Too many requests. Please wait a moment and try again.' }));
    expect(await trackOrder('demo.localhost', 'W-9', '01712345678', null)).toEqual({ kind: 'refused', message: 'Too many requests. Please wait a moment and try again.' });
    serve(() => json(400, { message: 'Cannot GET /api/v1/public/store/orders/track' }));
    expect((await trackOrder('demo.localhost', 'W-9', '01712345678', null)).kind).toBe('refused');
    serve(() => json(500, { message: 'Internal server error' }));
    expect(await trackOrder('demo.localhost', 'W-9', '01712345678', null)).toEqual({
      kind: 'refused',
      message: 'We could not look up your order right now. Please try again in a moment.',
    });
  });

  it('[SF-TRACK-004] a cancelled order shows no progress bar, and the page is never indexed or passed on in a referrer', async () => {
    serve(() => json(200, { ...order, status: 'CANCELLED', status_label: 'Cancelled' }));
    const html = renderToStaticMarkup(await Track({ searchParams: search({ order: 'W-1042', phone: '01712345678' }) }));
    expect(html).toContain('Cancelled');
    expect(html).not.toContain('aria-label="Progress"');
    const meta = await trackMeta();
    expect(meta.robots).toEqual({ index: false, follow: true });
    expect(meta.referrer).toBe('no-referrer');
  });

  it('[SF-TRACK-005] an online order that is not paid offers to pay again with the shop\'s gateways; any other order does not', async () => {
    const online = { ...config, payment_methods: [...config.payment_methods, { method: 'ONLINE', gateway: 'bkash', label: 'bKash', instructions: null, test_mode: true }] };
    const withGateway = (body: TrackResponse) =>
      fakeFetch((call) => {
        const path = apiPath(call);
        if (path.startsWith('/resolve')) return json(200, resolved());
        if (path === '/config') return json(200, online);
        return json(200, body);
      });
    const page = async () => renderToStaticMarkup(await Track({ searchParams: search({ order: 'W-1042', phone: '01712345678' }) }));
    withGateway({ ...order, payment_label: 'Payment not received yet', can_pay_online: true });
    const unpaid = await page();
    expect(unpaid).toContain('Pay for this order');
    expect(unpaid).toContain('Pay now');
    responseCache.clear();
    withGateway(order);
    const other = await page();
    expect(other).not.toContain('Pay for this order');
    expect(other).not.toContain('Pay now');
  });

  it('[SF-TRACK-006] while a payment is being checked the order page says so, asks the customer not to pay again and offers no pay button', async () => {
    const online = { ...config, payment_methods: [...config.payment_methods, { method: 'ONLINE', gateway: 'bkash', label: 'bKash', instructions: null, test_mode: true }] };
    fakeFetch((call) => {
      const path = apiPath(call);
      if (path.startsWith('/resolve')) return json(200, resolved());
      if (path === '/config') return json(200, online);
      return json(200, { ...order, payment_label: 'We are checking your payment', can_pay_online: false, payment_checking: true });
    });
    const html = renderToStaticMarkup(await Track({ searchParams: search({ order: 'W-1042', phone: '01712345678' }) }));
    expect(html).toContain('We are checking your payment. Please do not pay again yet.');
    expect(html).not.toContain('Pay now');
    expect(html).not.toContain('Pay for this order');
  });
});
