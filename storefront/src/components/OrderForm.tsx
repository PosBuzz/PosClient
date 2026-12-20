'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { CartItem } from '@/lib/cart';
import type { DeliveryArea, OrderResponse, PaymentGateway, PaymentMethodInfo, QuoteResponse } from '@/lib/contract';
import { formatMoney } from '@/lib/money';
import { newIdempotencyKey } from '@/lib/idempotency';
import { normalizePhone, parseOrderRequest } from '@/lib/requests';
import { orderAttribution } from '@/lib/tracking';

const keyOf = (m: PaymentMethodInfo) => (m.method === 'ONLINE' ? `ONLINE:${m.gateway}` : m.method);

export function methodLabel(m: PaymentMethodInfo): string {
  switch (m.method) {
    case 'COD':
      return 'Cash on delivery';
    case 'MANUAL_BKASH':
      return 'bKash (Send Money)';
    case 'MANUAL_NAGAD':
      return 'Nagad (Send Money)';
    default:
      return m.label;
  }
}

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
  methods,
  promo,
}: {
  methods: PaymentMethodInfo[];
  /** The promo code the visitor applied in the summary, if any */
  promo: string;
  items: CartItem[];
  area: DeliveryArea;
  quote: QuoteResponse | null;
  onPhone: (phone: string) => void;
  onStale: () => void;
  onPlaced: (order: OrderResponse, phone: string, gateway: PaymentGateway | null) => void;
}) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const attempt = useRef<{ order: string; key: string } | null>(null);
  const [choice, setChoice] = useState(methods[0] ? keyOf(methods[0]) : 'COD');
  const chosen = methods.find((m) => keyOf(m) === choice) ?? methods[0];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '');
    const order = {
      items: items.map(({ variant_id, qty }) => ({ variant_id, qty })),
      customer: { name: field('name'), phone: field('phone'), email: field('email') },
      address: { line: field('address'), area, district: field('district'), note: field('note') },
      consent: { terms: form.get('terms') === 'on', marketing: form.get('marketing') === 'on' },
      payment_method: chosen?.method ?? 'COD',
      ...(promo ? { promo_code: promo } : {}),
      ...(chosen?.method === 'ONLINE' ? { payment_gateway: chosen.gateway } : {}),
      ...(chosen && (chosen.method === 'MANUAL_BKASH' || chosen.method === 'MANUAL_NAGAD') ? { payment_ref: field('payment_ref') } : {}),
    };
    // The same order keeps its key; a changed one is a new order
    const fingerprint = JSON.stringify(order);
    if (attempt.current?.order !== fingerprint) attempt.current = { order: fingerprint, key: newIdempotencyKey() };

    // Read at the moment of ordering; it is not part of the order's fingerprint, so a retry stays the same order
    const from = orderAttribution();
    const parsed = parseOrderRequest({
      ...order,
      consent: { ...order.consent, tracking: from.consent },
      tracking: from.tracking,
      idempotency_key: attempt.current.key,
    });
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
        const placed = data as OrderResponse;
        onPlaced(placed, parsed.value.customer.phone, chosen?.method === 'ONLINE' ? chosen.gateway : null);
        // Paying online: straight to the gateway's page
        if (placed.payment?.status === 'REDIRECT') window.location.assign(placed.payment.redirect_url);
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
      <fieldset className="space-y-2">
        <legend className="font-semibold">Payment</legend>
        {methods.map((m) => (
          <label key={keyOf(m)} className={`card flex min-h-12 cursor-pointer items-center gap-3 border px-4 py-2 ${choice === keyOf(m) ? 'border-brand' : 'border-neutral-300'}`}>
            <input type="radio" name="payment" checked={choice === keyOf(m)} onChange={() => setChoice(keyOf(m))} />
            <span className="flex-1 text-sm">
              {methodLabel(m)}
              {m.method === 'ONLINE' && m.test_mode && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs">Test mode: no real money</span>}
            </span>
          </label>
        ))}
        {chosen?.instructions && <p className="whitespace-pre-line text-sm text-neutral-600">{chosen.instructions}</p>}
        {chosen && (chosen.method === 'MANUAL_BKASH' || chosen.method === 'MANUAL_NAGAD') && (
          <div className="space-y-2 text-sm">
            <p>
              Send the total with <strong>Send Money</strong> to <strong>{chosen.account_number}</strong>, then enter the transaction ID you get.
            </p>
            <label className={label}>
              Transaction ID
              <input name="payment_ref" required minLength={6} maxLength={20} autoComplete="off" className="field mt-1" />
            </label>
          </div>
        )}
      </fieldset>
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
