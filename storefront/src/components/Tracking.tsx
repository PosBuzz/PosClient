'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import {
  askConsentAgain,
  captureAttribution,
  configureTracking,
  consent,
  consentOpen,
  setConsent,
  subscribeConsent,
  trackPageView,
  trackPurchase,
  type TrackingConfig,
} from '@/lib/tracking';

const useConsent = () => useSyncExternalStore(subscribeConsent, consent, () => null);
// Nothing is shown in the server's HTML: only the browser knows whether the visitor already answered
const useBannerOpen = () => useSyncExternalStore(subscribeConsent, consentOpen, () => false);

/**
 * Remembers the campaign a visitor came from and, for a shop with tracking on, asks once for consent and reports page
 * views. Not rendered in a staff preview.
 */
export function Tracking({ config }: { config: TrackingConfig | null }) {
  // Set while rendering, so it is in place before any page's own effect reports an event
  configureTracking(config);
  const pathname = usePathname();
  const answer = useConsent();
  const open = useBannerOpen();

  useEffect(() => {
    captureAttribution(window.location.href);
  }, [pathname]);

  useEffect(() => {
    trackPageView();
  }, [pathname, answer]);

  if (!config || !open) return null;
  const names = [config.metaPixelId ? 'Meta (Facebook)' : '', config.ga4Id ? 'Google Analytics' : ''].filter(Boolean).join(' and ');
  return (
    // Sticky, not fixed: it takes its own room at the end of the page, so it never hides the last controls for good
    <section aria-label="Cookie consent" className="sticky bottom-0 z-30 border-t border-neutral-300 bg-white shadow-[0_-4px_12px_rgb(0_0_0/0.08)]">
      <div className="wrap flex flex-col gap-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
        <p>
          May this shop use cookies from {names} to measure its ads and visits? The shop works the same if you decline.
        </p>
        <div className="flex shrink-0 gap-2">
          <button type="button" className="btn btn-outline flex-1 sm:flex-none" onClick={() => setConsent('denied')}>
            Decline
          </button>
          <button type="button" className="btn btn-primary flex-1 sm:flex-none" onClick={() => setConsent('granted')}>
            Accept
          </button>
        </div>
      </div>
    </section>
  );
}

export function CookieSettings() {
  return (
    <button type="button" className="link cursor-pointer" onClick={askConsentAgain}>
      Cookie settings
    </button>
  );
}

/** The browser's Purchase for an order paid online, on the payment result page */
export function PurchaseEvent({ eventId, orderNumber, value }: { eventId: string; orderNumber: string; value: number }) {
  const answer = useConsent();
  useEffect(() => {
    trackPurchase({ eventId, orderNumber, value, items: [] });
  }, [eventId, orderNumber, value, answer]);
  return null;
}
