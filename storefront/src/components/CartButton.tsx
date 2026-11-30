'use client';

import { useCart } from './CartProvider';

export function CartButton() {
  const { count, openCart } = useCart();
  return (
    <button type="button" className="btn btn-outline shrink-0 px-3" onClick={openCart} aria-haspopup="dialog">
      Cart
      <span className="rounded-full bg-brand px-2 py-0.5 text-xs text-on-brand" aria-label={`${count} items`}>
        {count}
      </span>
    </button>
  );
}
