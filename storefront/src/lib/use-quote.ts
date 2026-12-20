'use client';

import { useEffect, useState } from 'react';
import type { CartItem } from './cart';
import type { DeliveryArea, QuoteResponse } from './contract';

export type QuoteState =
  | { status: 'empty' }
  | { status: 'loading'; quote: QuoteResponse | null }
  | { status: 'ready'; quote: QuoteResponse }
  | { status: 'error'; message: string };

const DEBOUNCE_MS = 300;
const FALLBACK = 'We could not price your cart. Please try again.';

/**
 * The server's price for the cart. Asked again whenever the lines or the area change, after a short pause (the API allows a
 * visitor 30 a minute); an answer to an older cart is never shown as current.
 */
export function useQuote(items: CartItem[], area: DeliveryArea, phone = '', promo = ''): QuoteState & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; quote?: QuoteResponse; message?: string } | null>(null);
  const body = items.length
    ? JSON.stringify({ items: items.map(({ variant_id, qty }) => ({ variant_id, qty })), area, ...(phone ? { phone } : {}), ...(promo ? { promo_code: promo } : {}) })
    : '';
  const key = `${attempt} ${body}`;

  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/quote', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data) setResult({ key, quote: data as QuoteResponse });
        else setResult({ key, message: typeof data?.message === 'string' ? data.message : FALLBACK });
      } catch {
        if (!controller.signal.aborted) setResult({ key, message: FALLBACK });
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [body, key]);

  const retry = () => setAttempt((value) => value + 1);
  if (!body) return { status: 'empty', retry };
  if (result?.key === key) {
    return result.quote ? { status: 'ready', quote: result.quote, retry } : { status: 'error', message: result.message!, retry };
  }
  return { status: 'loading', quote: result?.quote ?? null, retry };
}
