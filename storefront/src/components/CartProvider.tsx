'use client';

import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { addItem, countItems, removeItem, setQty, type AddResult, type CartItem } from '@/lib/cart';
import { getCart, getServerCart, saveCart, subscribeCart } from '@/lib/cart-store';
import { CartDrawer } from './CartDrawer';

interface CartContext {
  items: CartItem[];
  count: number;
  add: (item: CartItem, max: number) => AddResult;
  setQuantity: (variantId: number, qty: number) => void;
  remove: (variantId: number) => void;
  clear: () => void;
  openCart: () => void;
}

const Context = createContext<CartContext | null>(null);

export function useCart(): CartContext {
  const cart = useContext(Context);
  if (!cart) throw new Error('useCart needs a CartProvider');
  return cart;
}

export function CartProvider({ children }: { children: ReactNode }) {
  const items = useSyncExternalStore(subscribeCart, getCart, getServerCart);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const cart = useMemo<CartContext>(
    () => ({
      items,
      count: countItems(items),
      add: (item, max) => {
        const result = addItem(getCart(), item, max);
        if (result.added) saveCart(result.items);
        return result;
      },
      setQuantity: (variantId, qty) => saveCart(setQty(getCart(), variantId, qty)),
      remove: (variantId) => saveCart(removeItem(getCart(), variantId)),
      clear: () => saveCart([]),
      openCart: () => setOpen(true),
    }),
    [items],
  );
  return (
    <Context.Provider value={cart}>
      {children}
      {open && <CartDrawer onClose={close} />}
    </Context.Provider>
  );
}
