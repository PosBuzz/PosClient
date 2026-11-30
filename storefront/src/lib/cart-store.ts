import { parseCart, type CartItem } from './cart';

/** The browser's copy of the cart, shared by every component and tab of one shop */
export const CART_KEY = 'storefront.cart.v1';

const EMPTY: CartItem[] = [];
const listeners = new Set<() => void>();
let raw: string | null = null;
let items: CartItem[] = EMPTY;
// Used when storage is blocked (private window): the cart then lasts as long as the page
let memory: string | null = null;

function read(): string | null {
  try {
    return window.localStorage.getItem(CART_KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function getCart(): CartItem[] {
  const next = read();
  if (next !== raw) {
    raw = next;
    items = parseCart(next);
  }
  return items;
}

export const getServerCart = (): CartItem[] => EMPTY;

export function saveCart(next: CartItem[]) {
  const text = JSON.stringify(next);
  try {
    window.localStorage.setItem(CART_KEY, text);
    memory = null;
  } catch {
    memory = text;
  }
  listeners.forEach((listener) => listener());
}

export function subscribeCart(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
