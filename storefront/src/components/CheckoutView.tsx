'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DeliveryArea, OrderResponse, PaymentGateway, StoreConfig } from '@/lib/contract';
import { formatMoney, isZero } from '@/lib/money';
import { consent, subscribeConsent, trackEvent, trackPurchase } from '@/lib/tracking';
import { useQuote } from '@/lib/use-quote';
import { CartLines, CartMessages } from './CartLines';
import { useCart } from './CartProvider';
import { OrderForm, methodLabel } from './OrderForm';
import { PayNow } from './PayNow';
import { usePayHold } from './usePayHold';

const AREAS: Array<{ value: DeliveryArea; label: string; fee: 'inside_dhaka' | 'outside_dhaka' }> = [
  { value: 'INSIDE_DHAKA', label: 'Inside Dhaka', fee: 'inside_dhaka' },
  { value: 'OUTSIDE_DHAKA', label: 'Outside Dhaka', fee: 'outside_dhaka' },
];

/** The order this tab sent to a gateway: a gateway page can die, and Back then lands on an empty cart (D-100) */
const SENT_KEY = 'pb-sent-to-gateway';
const noChange = () => () => {};
function sentToGateway(): string | null {
  try {
    return window.sessionStorage.getItem(SENT_KEY);
  } catch {
    return null;
  }
}
function rememberSent(order: string, phone: string) {
  try {
    window.sessionStorage.setItem(SENT_KEY, new URLSearchParams({ order, phone }).toString());
  } catch {
    // Private browsing: the footer's "Track your order" still works
  }
}

export interface CheckoutProps {
  delivery: StoreConfig['delivery'];
  paymentMethods: StoreConfig['payment_methods'];
  ordersEnabled: boolean;
  contacts: Array<{ label: string; href: string }>;
}

export function CheckoutView({ delivery, paymentMethods, ordersEnabled, contacts }: CheckoutProps) {
  const { items, clear } = useCart();
  const [area, setArea] = useState<DeliveryArea>('INSIDE_DHAKA');
  const [phone, setPhone] = useState('');
  // The promo code the visitor has applied; the server decides whether it gives a saving (the quote says so)
  const [promo, setPromo] = useState('');
  const [placed, setPlaced] = useState<OrderResponse | null>(null);
  const [placedPhone, setPlacedPhone] = useState('');
  const [placedGateway, setPlacedGateway] = useState<PaymentGateway | null>(null);
  const state = useQuote(items, area, phone, promo);
  const sent = useSyncExternalStore(noChange, sentToGateway, () => null);
  const quote = state.status === 'ready' ? state.quote : state.status === 'loading' ? state.quote : null;

  // Reported once per visit to checkout, as soon as the server has priced the cart (or the visitor accepts)
  const answer = useSyncExternalStore(subscribeConsent, consent, () => null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || placed || state.status !== 'ready' || !state.quote.lines.length) return;
    started.current = trackEvent('InitiateCheckout', {
      value: Number(state.quote.total),
      items: state.quote.lines.map((line) => ({ id: line.variant_id, name: line.product_name, quantity: line.qty, price: Number(line.unit_price) })),
    });
  }, [state, placed, answer]);

  if (placed) {
    const track = `/track?order=${encodeURIComponent(placed.order_number)}&phone=${encodeURIComponent(placedPhone)}`;
    return (
      <div className="mx-auto max-w-lg py-10 text-center" role="status">
        <h2 className="text-2xl font-bold">Thank you, your order is placed</h2>
        <p className="mt-3">
          Order number <strong>{placed.order_number}</strong>
        </p>
        <PlacedPayment placed={placed} phone={placedPhone} methods={paymentMethods} gateway={placedGateway} />
        <ul className="mt-6 divide-y divide-neutral-200 border-y border-neutral-200 text-left text-sm" aria-label="Your order">
          {placed.lines.map((line) => (
            <li key={line.variant_id} className="flex justify-between gap-3 py-2">
              <span className="min-w-0">
                {line.qty} × {line.product_name}
                {line.variant_name && line.variant_name !== line.product_name ? ` (${line.variant_name})` : ''}
              </span>
              <span className="shrink-0">{formatMoney(line.line_total)}</span>
            </li>
          ))}
          <li className="flex justify-between py-2">
            <span>Delivery</span>
            <span>{isZero(placed.delivery) ? 'Free' : formatMoney(placed.delivery)}</span>
          </li>
          <li className="flex justify-between py-2 font-bold">
            <span>Total</span>
            <span>{formatMoney(placed.total)}</span>
          </li>
        </ul>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {/* A whole page load: this address carries the phone number, which no analytics tag may see */}
          <a href={track} className="btn btn-primary">
            Track this order
          </a>
          <Link href="/products" className="btn btn-outline">
            Continue shopping
          </Link>
        </div>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="py-10 text-center">
        {sent && <SentToGateway sent={sent} />}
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

        {!ordersEnabled && (
          <section>
            <h2 className="font-semibold">Payment</h2>
            <p className="mt-1 text-sm">{paymentMethods.map(methodLabel).join(', ') || 'Cash on delivery'}</p>
          </section>
        )}
        {ordersEnabled ? (
          <OrderForm
            items={items}
            area={area}
            quote={state.status === 'ready' ? state.quote : null}
            promo={promo}
            methods={paymentMethods}
            onPhone={setPhone}
            onStale={state.retry}
            onPlaced={(order, orderPhone, orderGateway) => {
              // An order paid at a gateway is a purchase once the money is confirmed (the payment result page)
              if (order.payment_method !== 'ONLINE') {
                trackPurchase({
                  eventId: order.purchase_event_id,
                  orderNumber: order.order_number,
                  value: Number(order.total),
                  items: order.lines.map((line) => ({ id: line.variant_id, name: line.product_name, quantity: line.qty, price: Number(line.unit_price) })),
                });
              }
              if (order.payment?.status === 'REDIRECT') rememberSent(order.order_number, orderPhone);
              setPlaced(order);
              setPlacedPhone(orderPhone);
              setPlacedGateway(orderGateway);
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
        {ordersEnabled && <PromoBox applied={promo} worked={state.status === 'ready' ? state.quote.promo_code !== null : null} onApply={setPromo} />}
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

/** The empty cart after Back from a gateway: the way back to the order, with paying offered only when it is not on hold */
function SentToGateway({ sent }: { sent: string }) {
  const query = new URLSearchParams(sent);
  const order = query.get('order') ?? '';
  const held = usePayHold(order, query.get('phone') ?? '');
  return (
    <p className="mb-6">
      Your order <strong>{order}</strong> is placed. {held ? 'We are checking your payment, so please do not pay again yet. ' : 'If you did not finish paying, '}
      {/* A whole page load: this address carries the phone number, which no analytics tag may see */}
      <a href={`/track?${sent}`} className="link">
        {held ? 'See your order' : 'open it to pay'}
      </a>
      .
    </p>
  );
}

/** Where the visitor types a promo code. The code is only remembered here; the server's quote says whether it worked. */
function PromoBox({ applied, worked, onApply }: { applied: string; worked: boolean | null; onApply: (code: string) => void }) {
  const [draft, setDraft] = useState('');
  if (applied) {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-sm" data-testid="promo-applied">
        <span>
          Code <strong>{applied}</strong>
          {worked === true && ' applied'}
          {worked === false && ' could not be used'}
        </span>
        <button
          type="button"
          className="link cursor-pointer"
          onClick={() => {
            onApply('');
            setDraft('');
          }}
        >
          Remove
        </button>
      </div>
    );
  }
  return (
    <form
      className="mt-3 flex gap-2"
      aria-label="Promo code"
      onSubmit={(event) => {
        event.preventDefault();
        onApply(draft.trim().toUpperCase().slice(0, 40));
      }}
    >
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        maxLength={40}
        autoComplete="off"
        autoCapitalize="characters"
        placeholder="Promo code"
        aria-label="Promo code"
        className="field min-w-0 flex-1"
      />
      <button type="submit" className="btn btn-outline" disabled={!draft.trim()}>
        Apply
      </button>
    </form>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-3">
    <dt>{label}</dt>
    <dd className="shrink-0">{value}</dd>
  </div>
);

/** What the customer is told after placing an order, by how they chose to pay */
function PlacedPayment({ placed, phone, methods, gateway }: { placed: OrderResponse; phone: string; methods: StoreConfig['payment_methods']; gateway: PaymentGateway | null }) {
  // Back from a gateway that reported a payment: no second payment is offered while it is being confirmed
  const held = usePayHold(placed.payment_method === 'ONLINE' ? placed.order_number : '', phone);
  if (placed.payment_method === 'ONLINE') {
    if (held) {
      return (
        <p className="mt-1" role="status">
          We are checking your payment. Please do not pay again yet. If money left your account and your order does not show as paid, contact the shop.
        </p>
      );
    }
    // The gateway the customer chose comes first; the others are there for when its page does not work
    const online = methods.flatMap((m) => (m.method === 'ONLINE' ? [m] : [])).sort((a, b) => Number(b.gateway === gateway) - Number(a.gateway === gateway));
    // Seen while the browser leaves for the gateway, and again if the customer comes back from a gateway page that died
    const redirected = placed.payment?.status === 'REDIRECT';
    return (
      <div className="mt-1">
        {redirected ? (
          <p>Taking you to the payment page. If it did not open or showed an error, you can pay again.</p>
        ) : (
          <>
            <p role="alert" className="text-red-700">
              {placed.payment?.message ?? 'The payment did not start.'}
            </p>
            <p className="mt-1">Your order is saved. You can try paying again.</p>
          </>
        )}
        {online.map((m) => (
          <PayNow key={m.gateway} order={placed.order_number} phone={phone} gateway={m.gateway} label={online.length > 1 ? `Pay with ${m.label}` : undefined} />
        ))}
      </div>
    );
  }
  if (placed.payment_method === 'MANUAL_BKASH' || placed.payment_method === 'MANUAL_NAGAD') {
    return <p className="mt-1">The shop will check your {placed.payment_method === 'MANUAL_BKASH' ? 'bKash' : 'Nagad'} payment of {formatMoney(placed.total)} and then confirm your order. Please keep your order number.</p>;
  }
  return <p className="mt-1">Pay {formatMoney(placed.cod_amount)} in cash when it arrives. Please keep your order number.</p>;
}
