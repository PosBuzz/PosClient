'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { DeliveryArea, OrderResponse, StoreConfig } from '@/lib/contract';
import { formatMoney, isZero } from '@/lib/money';
import { useQuote } from '@/lib/use-quote';
import { CartLines, CartMessages } from './CartLines';
import { useCart } from './CartProvider';
import { OrderForm } from './OrderForm';

const AREAS: Array<{ value: DeliveryArea; label: string; fee: 'inside_dhaka' | 'outside_dhaka' }> = [
  { value: 'INSIDE_DHAKA', label: 'Inside Dhaka', fee: 'inside_dhaka' },
  { value: 'OUTSIDE_DHAKA', label: 'Outside Dhaka', fee: 'outside_dhaka' },
];

export interface CheckoutProps {
  delivery: StoreConfig['delivery'];
  paymentInstructions: string | null;
  ordersEnabled: boolean;
  contacts: Array<{ label: string; href: string }>;
}

export function CheckoutView({ delivery, paymentInstructions, ordersEnabled, contacts }: CheckoutProps) {
  const { items, clear } = useCart();
  const [area, setArea] = useState<DeliveryArea>('INSIDE_DHAKA');
  const [phone, setPhone] = useState('');
  const [placed, setPlaced] = useState<OrderResponse | null>(null);
  const state = useQuote(items, area, phone);
  const quote = state.status === 'ready' ? state.quote : state.status === 'loading' ? state.quote : null;

  if (placed) {
    return (
      <div className="py-10 text-center" role="status">
        <h2 className="text-2xl font-bold">Thank you, your order is placed</h2>
        <p className="mt-3">
          Order number <strong>{placed.order_number}</strong>
        </p>
        <p className="mt-1">
          Pay {formatMoney(placed.cod_amount)} in cash when it arrives. Please keep your order number.
        </p>
        <Link href="/products" className="btn btn-primary mt-6">
          Continue shopping
        </Link>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="py-10 text-center">
        <p className="text-neutral-600">Your cart is empty.</p>
        <Link href="/products" className="btn btn-primary mt-4">
          Browse products
        </Link>
      </div>
    );
  }

  return (
    <div className="mt-4 grid items-start gap-8 lg:grid-cols-[1fr_22rem]">
      <div className="min-w-0 space-y-6">
        <section aria-label="Items">
          <CartLines items={items} quote={quote} />
        </section>

        <fieldset>
          <legend className="font-semibold">Delivery area</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {AREAS.map((option) => (
              <label key={option.value} className={`card flex min-h-12 cursor-pointer items-center gap-3 border px-4 py-2 ${area === option.value ? 'border-brand' : 'border-neutral-300'}`}>
                <input type="radio" name="area" checked={area === option.value} onChange={() => setArea(option.value)} />
                <span className="flex-1 text-sm">{option.label}</span>
                {delivery && <span className="text-sm text-neutral-600">{formatMoney(delivery[option.fee])}</span>}
              </label>
            ))}
          </div>
        </fieldset>

        <section>
          <h2 className="font-semibold">Payment</h2>
          <p className="mt-1 text-sm">Cash on delivery</p>
          {paymentInstructions && <p className="mt-1 whitespace-pre-line text-sm text-neutral-600">{paymentInstructions}</p>}
        </section>

        {ordersEnabled ? (
          <OrderForm
            items={items}
            area={area}
            quote={state.status === 'ready' ? state.quote : null}
            onPhone={setPhone}
            onStale={state.retry}
            onPlaced={(order) => {
              setPlaced(order);
              clear();
              window.scrollTo(0, 0);
            }}
          />
        ) : (
          <section className="card border border-amber-300 bg-amber-50 p-4">
            <h2 className="font-semibold">Online ordering is not open yet</h2>
            <p className="mt-1 text-sm">
              {contacts.length ? 'To order now, send us a message.' : 'To order now, please contact the shop.'} Your cart stays saved on this device.
            </p>
            {contacts.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-3">
                {contacts.map((contact) => (
                  <a key={contact.label} href={contact.href} rel="noopener" className="btn btn-primary">
                    {contact.label}
                  </a>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      <aside className="card border border-neutral-200 bg-white p-4 lg:sticky lg:top-4" aria-label="Order summary" aria-live="polite">
        <h2 className="font-semibold">Summary</h2>
        {state.status === 'error' && (
          <div role="alert" className="mt-3 text-sm text-red-700">
            <p>{state.message}</p>
            <div className="mt-1 flex gap-4">
              <button type="button" className="link cursor-pointer" onClick={state.retry}>
                Try again
              </button>
              <button type="button" className="link cursor-pointer" onClick={clear}>
                Empty cart
              </button>
            </div>
          </div>
        )}
        {state.status === 'loading' && <p className="mt-3 text-sm text-neutral-600">Updating prices…</p>}
        {state.status === 'ready' && (
          <div className="mt-3 space-y-3">
            <dl className="space-y-1 text-sm">
              <Row label="Subtotal" value={formatMoney(state.quote.subtotal)} />
              {!isZero(state.quote.discount) && <Row label={state.quote.discount_label ?? 'Discount'} value={`−${formatMoney(state.quote.discount)}`} />}
              <Row label="Delivery" value={state.quote.delivery_free ? 'Free' : formatMoney(state.quote.delivery)} />
              <div className="flex justify-between border-t border-neutral-200 pt-2 text-base font-bold">
                <dt>Total</dt>
                <dd>{formatMoney(state.quote.total)}</dd>
              </div>
            </dl>
            <CartMessages quote={state.quote} items={items} />
            {!state.quote.can_order && <p className="text-sm font-medium text-red-700">Please fix the items above before ordering.</p>}
          </div>
        )}
      </aside>
    </div>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-3">
    <dt>{label}</dt>
    <dd className="shrink-0">{value}</dd>
  </div>
);
