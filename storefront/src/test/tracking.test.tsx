// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Tracking } from '@/components/Tracking';
import { contentSecurityPolicy } from '@/lib/csp';
import { gate } from '@/lib/gate';
import { parseOrderRequest } from '@/lib/requests';
import {
  captureAttribution,
  configureTracking,
  isTrackablePath,
  orderAttribution,
  parseAttribution,
  reportedLocation,
  resetTrackingForTests,
  setConsent,
  trackEvent,
  trackPurchase,
  trackingConfig,
} from '@/lib/tracking';
import { apiPath, fakeFetch, json, resolved } from './fixtures';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const PIXEL = '123456789012345';
const GA = 'G-ABC123XYZ';
const clearCookies = () => {
  for (const part of document.cookie.split('; ')) document.cookie = `${part.split('=')[0]}=; Path=/; Max-Age=0`;
};
beforeEach(() => {
  clearCookies();
  window.localStorage.clear();
  resetTrackingForTests();
  document.head.innerHTML = '';
  delete window.fbq;
  delete window.gtag;
  delete window.dataLayer;
  window.history.replaceState(null, '', '/');
});

describe('tracking config and content security policy', () => {
  it('[SF-TRK-001] only well-formed ids are used, and nothing at all when neither tag is on', () => {
    expect(trackingConfig(null)).toBeNull();
    expect(trackingConfig({ meta_pixel_id: "1');alert(1)//", ga4_measurement_id: 'UA-1' })).toBeNull();
    expect(trackingConfig({ meta_pixel_id: PIXEL, ga4_measurement_id: null })).toEqual({ metaPixelId: PIXEL, ga4Id: null });
  });

  it('[SF-TRK-002] the policy allows Meta and Google hosts only for the tags a shop switched on', () => {
    const none = contentSecurityPolicy('n', false);
    expect(none).not.toMatch(/facebook|google/);
    const meta = contentSecurityPolicy('n', false, { meta: true, ga4: false });
    expect(meta).toContain('script-src \'self\' \'nonce-n\' \'strict-dynamic\' https://connect.facebook.net');
    expect(meta).toContain('connect-src \'self\' https://connect.facebook.net https://www.facebook.com');
    expect(meta).not.toContain('googletagmanager');
    const both = contentSecurityPolicy('n', false, { meta: true, ga4: true });
    expect(both).toContain('https://www.googletagmanager.com');
    expect(both).toContain('https://*.google-analytics.com');
    expect(both).toContain("object-src 'none'");
    expect(both).toContain("frame-ancestors 'none'");
  });

  it('[SF-TRK-003] the gate passes the tag hosts on for a live public site, and never for a preview', async () => {
    const answer = (body: object) => fakeFetch((call) => (apiPath(call).startsWith('/resolve') ? json(200, body) : json(404, {})));
    const visitor = { host: 'tag-demo.localhost', port: null } as never;
    answer(resolved({ tracking: { meta_pixel_id: PIXEL, ga4_measurement_id: null } }));
    expect(await gate(visitor, '/')).toMatchObject({ kind: 'pass', tracking: { meta: true, ga4: false } });
    answer(resolved({ tracking: null }));
    expect(await gate({ host: 'tag-demo2.localhost', port: null } as never, '/')).toEqual({ kind: 'pass' });
  });
});

describe('campaign capture and the order', () => {
  it('[SF-TRK-010] UTM labels and click ids are read from the address, cut to the API limits, and an ad click without UTM is named after its platform', () => {
    const url = new URL(`https://s.example/products/tee?utm_source=Facebook&utm_campaign=${'x'.repeat(400)}&fbclid=abc&other=1`);
    const found = parseAttribution(url, 5)!;
    expect(found.utm_source).toBe('Facebook');
    expect(found.utm_campaign).toHaveLength(150);
    expect(found).toMatchObject({ fbclid: 'abc', landing_path: '/products/tee', at: 5 });
    expect(found).not.toHaveProperty('other');
    expect(parseAttribution(new URL('https://s.example/?fbclid=1'), 1)).toMatchObject({ utm_source: 'facebook' });
    expect(parseAttribution(new URL('https://s.example/?gclid=1'), 1)).toMatchObject({ utm_source: 'google' });
    expect(parseAttribution(new URL('https://s.example/?q=1'), 1)).toBeNull();
  });

  it('[SF-TRK-011] the last campaign link wins and a plain visit keeps what is remembered', () => {
    configureTracking(null);
    captureAttribution('https://s.example/?utm_source=a&utm_campaign=one');
    captureAttribution('https://s.example/about');
    expect(orderAttribution().tracking).toMatchObject({ utm_source: 'a', utm_campaign: 'one' });
    captureAttribution('https://s.example/?utm_source=b');
    expect(orderAttribution().tracking.utm_source).toBe('b');
    expect(orderAttribution().tracking.utm_campaign).toBeUndefined();
  });

  it('[SF-TRK-012] ad platform ids go with an order only after the visitor accepted; labels always', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: null });
    captureAttribution('https://s.example/?utm_source=facebook&fbclid=CLICK');
    document.cookie = '_fbp=fb.1.1.222; Path=/';
    const plain = orderAttribution();
    expect(plain.consent).toBe(false);
    expect(plain.tracking).toMatchObject({ utm_source: 'facebook' });
    for (const key of ['fbclid', 'fbp', 'fbc', 'gclid']) expect(plain.tracking).not.toHaveProperty(key);
    setConsent('granted');
    const accepted = orderAttribution();
    expect(accepted.consent).toBe(true);
    expect(accepted.tracking).toMatchObject({ utm_source: 'facebook', fbclid: 'CLICK', fbp: 'fb.1.1.222' });
    expect(accepted.tracking.fbc).toMatch(/^fb\.1\.\d+\.CLICK$/);
  });

  it('[SF-TRK-013] declining forgets the click ids already kept', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: null });
    setConsent('granted');
    captureAttribution('https://s.example/?utm_source=facebook&fbclid=CLICK&gclid=G');
    setConsent('denied');
    expect(orderAttribution().tracking).toMatchObject({ utm_source: 'facebook' });
    expect(orderAttribution().tracking).not.toHaveProperty('fbclid');
    expect(orderAttribution().tracking).not.toHaveProperty('gclid');
  });

  it('[SF-TRK-014] the order request carries tracking and the consent flag, cut to the API limits, and nothing else', () => {
    const base = {
      idempotency_key: 'abcdefghijklmnop1234',
      items: [{ variant_id: 11, qty: 1 }],
      customer: { name: 'Rina', phone: '01712345678' },
      address: { line: 'House 5, Road 3', area: 'INSIDE_DHAKA' },
    };
    const parsed = parseOrderRequest({
      ...base,
      consent: { terms: true, tracking: true },
      tracking: { utm_source: 'f'.repeat(300), gclid: 'g', price: '1', fbp: ' fb.1 ' },
    });
    expect(parsed).toMatchObject({ ok: true, value: { consent: { terms: true, marketing: false, tracking: true }, tracking: { gclid: 'g', fbp: 'fb.1' } } });
    const tracking = (parsed as { value: { tracking: Record<string, string> } }).value.tracking;
    expect(tracking.utm_source).toHaveLength(100);
    expect(tracking).not.toHaveProperty('price');
    expect(parseOrderRequest({ ...base, consent: { terms: true } })).toMatchObject({ ok: true, value: { consent: { terms: true, marketing: false } } });
    expect((parseOrderRequest({ ...base, consent: { terms: true } }) as { value: object }).value).not.toHaveProperty('tracking');
  });
});

describe('tags load only with consent', () => {
  const scripts = () => [...document.querySelectorAll('script')].map((s) => s.src);

  it('[SF-TRK-020] nothing loads or is reported before the visitor accepts', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: GA });
    expect(trackEvent('AddToCart', { value: 1, items: [] })).toBe(false);
    expect(scripts()).toEqual([]);
    expect(window.fbq).toBeUndefined();
    setConsent('denied');
    expect(trackEvent('ViewContent', { value: 1, items: [] })).toBe(false);
    expect(scripts()).toEqual([]);
  });

  it('[SF-TRK-021] after Accept both tags load once, events carry the same id as the server and GA4 gets its own event names', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: GA });
    setConsent('granted');
    const fbq = vi.fn();
    expect(trackEvent('AddToCart', { value: 1000, items: [{ id: 11, name: 'Tee', quantity: 2, price: 500 }] })).toBe(true);
    expect(scripts()).toEqual(['https://connect.facebook.net/en_US/fbevents.js', `https://www.googletagmanager.com/gtag/js?id=${GA}`]);
    expect(trackEvent('ViewContent', { value: 1, items: [] })).toBe(true);
    expect(scripts()).toHaveLength(2);
    const queued = window.fbq!.queue as unknown[][];
    expect(queued[0]).toEqual(['set', 'autoConfig', false, PIXEL]);
    expect(queued[1]).toEqual(['init', PIXEL]);
    expect(queued[2]).toEqual(['track', 'AddToCart', { currency: 'BDT', value: 1000, content_type: 'product', content_ids: ['11'], num_items: 2 }]);
    void fbq;
    trackEvent('Purchase', { value: 1380, orderNumber: 'W-1', eventId: 'purchase_x', items: [] });
    const last = window.fbq!.queue.at(-1) as unknown[];
    expect(last).toEqual(['track', 'Purchase', { currency: 'BDT', value: 1380, order_id: 'W-1' }, { eventID: 'purchase_x' }]);
    const ga = (window.dataLayer as ArrayLike<unknown>[]).map((entry) => Array.from(entry));
    expect(ga.at(-1)).toEqual(['event', 'purchase', { currency: 'BDT', value: 1380, transaction_id: 'W-1', items: [], send_to: GA }]);
    expect(ga.find((entry) => entry[0] === 'config')).toEqual(['config', GA, { send_page_view: false }]);
  });

  it('[SF-TRK-022] a purchase is reported once per order however often the page is shown', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: null });
    setConsent('granted');
    const sale = { eventId: 'purchase_once', orderNumber: 'W-2', value: 10, items: [] };
    trackPurchase(sale);
    trackPurchase(sale);
    const purchases = (window.fbq!.queue as unknown[][]).filter((entry) => entry[1] === 'Purchase');
    expect(purchases).toHaveLength(1);
  });

  it('[SF-TRK-023] pages that name a customer or an order are never reported, and analytics only sees the path and the utm labels', () => {
    expect(isTrackablePath('/track')).toBe(false);
    expect(isTrackablePath('/pay/return/bkash/pa_1')).toBe(false);
    expect(isTrackablePath('/pay/result/bkash/pa_1')).toBe(true);
    expect(isTrackablePath('/products/tee')).toBe(true);
    expect(reportedLocation('https://s.example/products/tee?utm_source=a&phone=0171&order=W-1#x')).toBe('https://s.example/products/tee?utm_source=a');
    configureTracking({ metaPixelId: PIXEL, ga4Id: null });
    setConsent('granted');
    window.history.replaceState(null, '', '/track?order=W-1&phone=01712345678');
    expect(trackEvent('ViewContent', { value: 1, items: [] })).toBe(false);
    expect(scripts()).toEqual([]);
  });

  it('[SF-TRK-024] the payment result address loses the gateway answer before a tag can read it', () => {
    configureTracking({ metaPixelId: PIXEL, ga4Id: null });
    setConsent('granted');
    window.history.replaceState(null, '', '/pay/result/sslcommerz/pa_1?val_id=SECRET&tran_id=pa_1');
    trackEvent('ViewContent', { value: 1, items: [] });
    expect(window.location.search).toBe('');
  });
});

describe('the consent banner', () => {
  it('[SF-TRK-030] asks once, hides after an answer, and Accept switches the tags on', async () => {
    const user = userEvent.setup();
    render(<Tracking config={{ metaPixelId: PIXEL, ga4Id: GA }} />);
    expect(screen.getByRole('region', { name: 'Cookie consent' }).textContent).toContain('Meta (Facebook) and Google Analytics');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(screen.queryByRole('region', { name: 'Cookie consent' })).toBeNull();
    expect(document.cookie).toContain('sf_consent=granted');
    expect(document.querySelectorAll('script').length).toBe(2);
  });

  it('[SF-TRK-031] a shop with no tags shows no banner and loads nothing', () => {
    render(<Tracking config={null} />);
    expect(screen.queryByRole('region', { name: 'Cookie consent' })).toBeNull();
    expect(document.querySelectorAll('script')).toHaveLength(0);
  });

  it('[SF-TRK-032] Decline keeps everything off and is remembered', async () => {
    const user = userEvent.setup();
    render(<Tracking config={{ metaPixelId: PIXEL, ga4Id: null }} />);
    await user.click(screen.getByRole('button', { name: 'Decline' }));
    expect(document.cookie).toContain('sf_consent=denied');
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect(window.fbq).toBeUndefined();
  });
});
