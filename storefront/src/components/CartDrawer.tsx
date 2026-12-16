'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { formatMoney } from '@/lib/money';
import { useQuote } from '@/lib/use-quote';
import { CartLines, CartMessages } from './CartLines';
import { useCart } from './CartProvider';

export function CartDrawer({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { items, clear } = useCart();
  const state = useQuote(items, 'INSIDE_DHAKA');
  const quote = state.status === 'ready' ? state.quote : state.status === 'loading' ? state.quote : null;

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label="Your cart"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop is a click on the dialog itself
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-full flex-col bg-white">
        <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
          <h2 className="text-lg font-bold">Your cart</h2>
          <button type="button" className="btn btn-outline px-3" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4">
          {items.length ? (
            <CartLines items={items} quote={quote} onNavigate={onClose} />
          ) : (
            <p className="py-10 text-center text-neutral-600">Your cart is empty.</p>
          )}
        </div>

        {items.length > 0 && (
          <div className="space-y-3 border-t border-neutral-200 px-4 py-4" aria-live="polite">
            {state.status === 'error' && (
              <div role="alert" className="text-sm text-red-700">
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
            {state.status === 'loading' && <p className="text-sm text-neutral-600">Updating prices…</p>}
            {state.status === 'ready' && (
              <>
                <CartMessages quote={state.quote} items={items} />
                <p className="flex justify-between font-semibold">
                  <span>Subtotal</span>
                  <span>{formatMoney(state.quote.subtotal)}</span>
                </p>
                <p className="text-xs text-neutral-600">Delivery and offers are shown at checkout.</p>
              </>
            )}
            <Link href="/checkout" className="btn btn-primary w-full" onClick={onClose}>
              Checkout
            </Link>
          </div>
        )}
      </div>
    </dialog>
  );
}
