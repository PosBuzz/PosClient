'use client';

import Link from 'next/link';
import type { CartItem } from '@/lib/cart';
import { MAX_QTY } from '@/lib/cart';
import type { QuoteResponse } from '@/lib/contract';
import { formatMoney } from '@/lib/money';
import { productPath } from '@/lib/slug';
import { useCart } from './CartProvider';
import { QtyStepper } from './QtyStepper';
import { ShopImage } from './ShopImage';

/**
 * The lines of the cart. Names, prices and totals are the quote's; without a quote (loading, or the server cannot price
 * the cart) the names kept in the browser still let a line be changed or removed.
 */
export function CartLines({ items, quote, onNavigate }: { items: CartItem[]; quote: QuoteResponse | null; onNavigate?: () => void }) {
  const { setQuantity, remove } = useCart();
  return (
    <ul className="divide-y divide-neutral-200">
      {items.map((item) => {
        const line = quote?.lines.find((entry) => entry.variant_id === item.variant_id);
        const name = line?.product_name ?? item.name;
        const variant = line?.variant_name ?? item.variant;
        const slug = line?.product_slug ?? item.slug;
        const problems = quote?.messages.filter((message) => message.variant_id === item.variant_id) ?? [];
        const unavailable = line && !line.available;
        return (
          <li key={item.variant_id} className="flex gap-3 py-3">
            <ShopImage image={line?.image ?? null} alt={name} sizes="64px" className="card h-20 w-16 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex justify-between gap-2">
                <Link href={productPath(slug)} className="text-sm font-medium hover:underline" onClick={onNavigate}>
                  {name}
                </Link>
                {line && line.qty === item.qty && <p className="shrink-0 text-sm font-semibold">{formatMoney(line.line_total)}</p>}
              </div>
              <p className="text-xs text-neutral-600">
                {variant}
                {line ? ` · ${formatMoney(line.unit_price)} each` : ''}
              </p>
              {problems.map((message) => (
                <p key={message.text} className={`mt-1 text-xs font-medium ${message.kind === 'info' ? 'text-neutral-600' : 'text-red-700'}`}>
                  {message.text}
                </p>
              ))}
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <QtyStepper
                  label={`${name} ${variant}`}
                  value={item.qty}
                  max={line ? Math.max(line.max_qty, line.qty_step ?? 1) : MAX_QTY}
                  step={line?.qty_step ?? item.step ?? 1}
                  onChange={(qty) => setQuantity(item.variant_id, qty)}
                />
                {unavailable && line.max_qty > 0 && (
                  <button type="button" className="link cursor-pointer text-sm" onClick={() => setQuantity(item.variant_id, line.max_qty)}>
                    Update quantity
                  </button>
                )}
                <button type="button" className="link cursor-pointer text-sm text-neutral-600" onClick={() => remove(item.variant_id)} aria-label={`Remove ${name}`}>
                  Remove
                </button>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Messages about the whole cart (a line's own messages are shown on the line) */
export function CartMessages({ quote, items }: { quote: QuoteResponse; items: CartItem[] }) {
  const own = new Set(items.map((item) => item.variant_id));
  const messages = quote.messages.filter((message) => message.variant_id === undefined || !own.has(message.variant_id));
  if (!messages.length) return null;
  return (
    <ul className="space-y-1">
      {messages.map((message) => (
        <li key={message.text} className={`text-sm ${message.kind === 'info' ? 'text-neutral-700' : 'font-medium text-red-700'}`}>
          {message.text}
        </li>
      ))}
    </ul>
  );
}
