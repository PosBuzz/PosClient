/**
 * The shop's visitor tracking, in the browser only (PLAN 27.6, D-098):
 * - campaign labels (UTM, click ids) are remembered for 30 days in a first-party cookie and sent with the order;
 * - the Meta Pixel and Google Analytics load only when the shop switched them on **and** the visitor accepted;
 * - nothing runs on pages whose address carries personal details (`/track`).
 */
export interface TrackingConfig {
  metaPixelId: string | null;
  ga4Id: string | null;
}

export const CONSENT_COOKIE = 'sf_consent';
export const ATTRIBUTION_COOKIE = 'sf_attr';
const CONSENT_DAYS = 180;
const ATTRIBUTION_DAYS = 30;

export const META_SCRIPT = 'https://connect.facebook.net/en_US/fbevents.js';
export const GA4_SCRIPT = 'https://www.googletagmanager.com/gtag/js';

/** Ids go into script addresses and calls, so only their documented shapes are used */
export function trackingConfig(raw: { meta_pixel_id?: string | null; ga4_measurement_id?: string | null } | null | undefined): TrackingConfig | null {
  const metaPixelId = /^\d{5,20}$/.test(raw?.meta_pixel_id ?? '') ? (raw!.meta_pixel_id as string) : null;
  const ga4Id = /^G-[A-Z0-9]{4,20}$/.test(raw?.ga4_measurement_id ?? '') ? (raw!.ga4_measurement_id as string) : null;
  return metaPixelId || ga4Id ? { metaPixelId, ga4Id } : null;
}

// ---------------------------------------------------------------- cookies

function readCookie(name: string): string | null {
  const found = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`));
  if (!found) return null;
  try {
    return decodeURIComponent(found.slice(name.length + 1));
  } catch {
    return null;
  }
}

function writeCookie(name: string, value: string, days: number) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${days * 86_400}; SameSite=Lax${secure}`;
}

// ---------------------------------------------------------------- consent

export type Consent = 'granted' | 'denied';
const listeners = new Set<() => void>();
let asking = false;

const notify = () => listeners.forEach((listener) => listener());

export function subscribeConsent(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function consent(): Consent | null {
  const value = readCookie(CONSENT_COOKIE);
  return value === 'granted' || value === 'denied' ? value : null;
}

/** Whether the question is on screen: not answered yet, or reopened from the footer */
export const consentOpen = () => asking || consent() === null;

export function askConsentAgain() {
  asking = true;
  notify();
}

export function setConsent(value: Consent) {
  const before = consent();
  writeCookie(CONSENT_COOKIE, value, CONSENT_DAYS);
  asking = false;
  if (value === 'denied') {
    forgetAdCookies();
    forgetClickIds();
  }
  notify();
  // Scripts already running can only be stopped by loading the page again without them
  if (before === 'granted' && value === 'denied') window.location.reload();
}

/** The cookies the two tags set on this host */
function forgetAdCookies() {
  const names = document.cookie.split('; ').map((part) => part.split('=')[0]);
  const parts = window.location.hostname.split('.');
  const domains = ['', ...parts.map((_, at) => parts.slice(at).join('.')).filter((domain) => domain.includes('.'))];
  for (const name of names) {
    if (!/^(_fbp|_fbc|_ga(_.+)?|_gid|_gcl_.+)$/.test(name)) continue;
    for (const domain of domains) document.cookie = `${name}=; Path=/; Max-Age=0${domain ? `; Domain=${domain}` : ''}`;
  }
}

// ---------------------------------------------------------------- attribution

export interface Attribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  fbclid?: string;
  gclid?: string;
  landing_path?: string;
  /** When it was captured, for Meta's `fbc` format */
  at?: number;
}

const LIMITS = { utm_source: 100, utm_medium: 100, utm_campaign: 150, utm_term: 150, utm_content: 150, fbclid: 300, gclid: 300 } as const;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (value: string | null | undefined, max: number) => (value ?? '').replace(CONTROL, '').trim().slice(0, max);

/** The campaign labels of an address, or null when it has none. An ad click without UTM tags is named after its platform */
export function parseAttribution(url: URL, now: number): Attribution | null {
  const found: Attribution = {};
  for (const [key, max] of Object.entries(LIMITS) as Array<[keyof typeof LIMITS, number]>) {
    const value = clean(url.searchParams.get(key), max);
    if (value) found[key] = value;
  }
  if (!Object.keys(found).length) return null;
  if (!found.utm_source && found.fbclid) found.utm_source = 'facebook';
  if (!found.utm_source && found.gclid) found.utm_source = 'google';
  return { ...found, landing_path: url.pathname.slice(0, 300), at: now };
}

export function storedAttribution(): Attribution | null {
  try {
    const value: unknown = JSON.parse(readCookie(ATTRIBUTION_COOKIE) ?? 'null');
    return value && typeof value === 'object' ? (value as Attribution) : null;
  } catch {
    return null;
  }
}

/** The last campaign link wins; a visit without one keeps what is remembered */
export function captureAttribution(href: string, now = Date.now()) {
  const found = parseAttribution(new URL(href), now);
  if (!found) return;
  if (consent() === 'denied') {
    delete found.fbclid;
    delete found.gclid;
  }
  writeCookie(ATTRIBUTION_COOKIE, JSON.stringify(found), ATTRIBUTION_DAYS);
}

function forgetClickIds() {
  const kept = storedAttribution();
  if (!kept || (!kept.fbclid && !kept.gclid)) return;
  delete kept.fbclid;
  delete kept.gclid;
  writeCookie(ATTRIBUTION_COOKIE, JSON.stringify(kept), ATTRIBUTION_DAYS);
}

// ---------------------------------------------------------------- what the order carries

let config: TrackingConfig | null = null;
export const configureTracking = (next: TrackingConfig | null) => {
  config = next;
};

const accepted = () => config !== null && consent() === 'granted';

/** The campaign labels for an order; the ad platforms' ids go only when the visitor accepted */
export function orderAttribution(): { consent: boolean; tracking: Record<string, string> } {
  const kept = storedAttribution() ?? {};
  const tracking: Record<string, string> = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'landing_path'] as const) {
    if (typeof kept[key] === 'string' && kept[key]) tracking[key] = kept[key];
  }
  if (accepted()) {
    if (kept.fbclid) tracking.fbclid = kept.fbclid;
    if (kept.gclid) tracking.gclid = kept.gclid;
    const fbp = readCookie('_fbp');
    const fbc = readCookie('_fbc') ?? (kept.fbclid ? `fb.1.${kept.at ?? Date.now()}.${kept.fbclid}` : null);
    if (fbp) tracking.fbp = fbp.slice(0, 300);
    if (fbc) tracking.fbc = fbc.slice(0, 300);
  }
  return { consent: accepted(), tracking };
}

// ---------------------------------------------------------------- tags

type Fbq = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[]; push?: unknown; loaded?: boolean; version?: string; disablePushState?: boolean };
declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const loaded = new Set<string>();
export const resetTrackingForTests = () => {
  loaded.clear();
  config = null;
  asking = false;
};

function inject(src: string) {
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  document.head.appendChild(script);
}

function loadMeta(id: string) {
  if (loaded.has(id)) return;
  loaded.add(id);
  if (!window.fbq) {
    const fbq = function (...args: unknown[]) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    } as Fbq;
    fbq.queue = [];
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = '2.0';
    // Page views are sent by us, so a page we do not track is never reported by the history API
    fbq.disablePushState = true;
    window.fbq = fbq;
    window._fbq = fbq;
    inject(META_SCRIPT);
  }
  // No automatic button or form collection: only the events below are sent
  window.fbq('set', 'autoConfig', false, id);
  window.fbq('init', id);
}

function loadGa4(id: string) {
  if (loaded.has(id)) return;
  loaded.add(id);
  window.dataLayer = window.dataLayer ?? [];
  window.gtag = function gtag() {
    // gtag.js reads the `arguments` object itself, not an array
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag('js', new Date());
  window.gtag('config', id, { send_page_view: false });
  inject(`${GA4_SCRIPT}?id=${encodeURIComponent(id)}`);
}

/** Pages whose address names a customer or an order are never reported */
export const isTrackablePath = (path: string) => !/^\/(track|pay\/return)(\/|$)/.test(path);

/** The address as analytics may see it: the path and the campaign labels, nothing else */
export function reportedLocation(href: string): string {
  const url = new URL(href);
  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams) if (key.startsWith('utm_')) kept.append(key, value);
  const query = kept.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}

function ready(): boolean {
  if (typeof window === 'undefined' || !accepted() || !isTrackablePath(window.location.pathname)) return false;
  // A gateway's answer is in the payment page's address: it is removed before any tag can read it
  if (window.location.pathname.startsWith('/pay/') && window.location.search) {
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }
  if (config!.metaPixelId) loadMeta(config!.metaPixelId);
  if (config!.ga4Id) loadGa4(config!.ga4Id);
  return true;
}

export interface TrackedItem {
  id: number | string;
  name?: string;
  quantity: number;
  price: number;
}

const EVENTS = {
  ViewContent: 'view_item',
  AddToCart: 'add_to_cart',
  InitiateCheckout: 'begin_checkout',
  Purchase: 'purchase',
} as const;
export type ShopEvent = keyof typeof EVENTS;

export function trackPageView() {
  if (!ready()) return;
  if (config!.metaPixelId) window.fbq!('track', 'PageView');
  if (config!.ga4Id) window.gtag!('event', 'page_view', { page_location: reportedLocation(window.location.href), send_to: config!.ga4Id });
}

/** True when the event was handed to a tag */
export function trackEvent(name: ShopEvent, data: { value: number; items: TrackedItem[]; eventId?: string; orderNumber?: string }): boolean {
  if (!ready()) return false;
  if (config!.metaPixelId) {
    const payload = {
      currency: 'BDT',
      value: data.value,
      ...(data.items.length
        ? {
            content_type: 'product',
            content_ids: data.items.map((item) => String(item.id)),
            num_items: data.items.reduce((sum, item) => sum + item.quantity, 0),
          }
        : {}),
      ...(data.orderNumber ? { order_id: data.orderNumber } : {}),
    };
    // The same id as the server's event, so Meta counts a purchase once
    window.fbq!('track', name, payload, ...(data.eventId ? [{ eventID: data.eventId }] : []));
  }
  if (config!.ga4Id) {
    window.gtag!('event', EVENTS[name], {
      currency: 'BDT',
      value: data.value,
      ...(data.orderNumber ? { transaction_id: data.orderNumber } : {}),
      items: data.items.map((item) => ({ item_id: String(item.id), item_name: item.name, quantity: item.quantity, price: item.price })),
      send_to: config!.ga4Id,
    });
  }
  return true;
}

/** A purchase is reported once per order, however often its page is shown */
export function trackPurchase(data: { eventId: string; orderNumber: string; value: number; items: TrackedItem[] }) {
  const key = `sf_${data.eventId}`;
  try {
    if (window.localStorage.getItem(key)) return;
    if (trackEvent('Purchase', data)) window.localStorage.setItem(key, '1');
  } catch {
    trackEvent('Purchase', data);
  }
}
