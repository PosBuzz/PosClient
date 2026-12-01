'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { CartItem } from '@/lib/cart';
import type { DeliveryArea, OrderResponse, QuoteResponse } from '@/lib/contract';
import { formatMoney } from '@/lib/money';
import { newIdempotencyKey } from '@/lib/idempotency';
import { normalizePhone, parseOrderRequest } from '@/lib/requests';

const FAILED = 'We could not place your order. Please try again or contact the shop.';

/**
 * Cash-on-delivery details, sent to `/api/orders` (contract 4.10). An order counts as placed only when the server answers
 * with an order number. Retries of the same order reuse one idempotency key, so it cannot be placed twice.
 */
export function OrderForm({
  items,
  area,
  quote,
  onPhone,
  onStale,
  onPlaced,
}: {
  items: CartItem[];
  area: DeliveryArea;
  quote: QuoteResponse | null;
  onPhone: (phone: string) => void;
  onStale: () => void;
  onPlaced: (order: OrderResponse, phone: string) => void;
}) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const attempt = useRef<{ order: string; key: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '');
    const order = {
      items: items.map(({ variant_id, qty }) => ({ variant_id, qty })),
      customer: { name: field('name'), phone: field('phone'), email: field('email') },
      address: { line: field('address'), area, district: field('district'), note: field('note') },
      consent: { terms: form.get('terms') === 'on', marketing: form.get('marketing') === 'on' },
    };
    // The same order keeps its key; a changed one is a new order
    const fingerprint = JSON.stringify(order);
    if (attempt.current?.order !== fingerprint) attempt.current = { order: fingerprint, key: newIdempotencyKey() };

    const parsed = parseOrderRequest({ ...order, idempotency_key: attempt.current.key });
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setError('');
    setSending(true);
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsed.value),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && typeof data?.order_number === 'string') {
        onPlaced(data as OrderResponse, parsed.value.customer.phone);
        return;
      }
      setError(!response.ok && typeof data?.message === 'string' ? data.message : FAILED);
      // Stock changed since the price was worked out
      if (response.status === 409) onStale();
    } catch {
      setError(FAILED);
    }
    setSending(false);
  }

  const label = 'block text-sm font-medium';
  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Delivery details">
      <h2 className="font-semibold">Your details</h2>
      <label className={label}>
        Name
        <input name="name" required minLength={2} maxLength={100} autoComplete="name" className="field mt-1" />
      </label>
      <label className={label}>
        Mobile number
        <input
          name="phone"
          type="tel"
          required
          maxLength={20}
          autoComplete="tel"
          inputMode="tel"
          placeholder="01XXXXXXXXX"
          className="field mt-1"
          // Some offers are for existing customers: the price is worked out again once the number is complete
          onBlur={(event) => onPhone(normalizePhone(event.target.value) ?? '')}
        />
      </label>
      <label className={label}>
        Email (optional)
        <input name="email" type="email" maxLength={200} autoComplete="email" className="field mt-1" />
      </label>
      <label className={label}>
        Address
        <textarea name="address" required minLength={5} maxLength={300} rows={3} autoComplete="street-address" className="field mt-1" />
      </label>
      <label className={label}>
        District (optional)
        <input name="district" maxLength={60} className="field mt-1" />
      </label>
      <label className={label}>
        Note for the shop (optional)
        <input name="note" maxLength={300} className="field mt-1" />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input name="terms" type="checkbox" required className="mt-1" />I agree that the shop may use these details to deliver my order.
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input name="marketing" type="checkbox" className="mt-1" />
        Send me offers from this shop.
      </label>
      {error && (
        <p role="alert" className="text-sm font-medium text-red-700">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary w-full" disabled={sending || !quote?.can_order}>
        {sending ? 'Placing your order…' : quote ? `Place order · ${formatMoney(quote.total)}` : 'Place order'}
      </button>
    </form>
  );
}
