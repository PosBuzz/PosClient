'use client';

import { useEffect, useState } from 'react';

/**
 * Whether paying again for this order is on hold (the shop is confirming a payment the gateway's page reported, D-102).
 * Asked when the page shows, and again when the browser restores it after Back from a gateway. A failed ask changes
 * nothing: the server refuses a second payment in that time whatever this page shows.
 */
export function usePayHold(order: string, phone: string): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!order || !phone) return;
    let live = true;
    const ask = async () => {
      try {
        const response = await fetch('/api/pay/state', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ order, phone }),
        });
        const data = await response.json();
        if (live && response.ok && typeof data?.checking === 'boolean') setHeld(data.checking);
      } catch {
        // Offline or refused: keep what we had
      }
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void ask();
    };
    void ask();
    window.addEventListener('pageshow', restored);
    return () => {
      live = false;
      window.removeEventListener('pageshow', restored);
    };
  }, [order, phone]);
  return held;
}
