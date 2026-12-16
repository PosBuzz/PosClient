/**
 * The cart lives in the visitor's browser (one origin per shop). It keeps variant ids and quantities, plus the names only so
 * a line can still be shown and removed when the server cannot price it. No price is ever stored or sent: the server
 * re-prices everything (storefront-api.md 4.9).
 */
export interface CartItem {
  variant_id: number;
  qty: number;
  slug: string;
  name: string;
  variant: string;
}

export const MAX_LINES = 30;
export const MAX_QTY = 99;

const clamp = (qty: number, max: number) => Math.max(1, Math.min(Math.floor(qty) || 1, max, MAX_QTY));

export type AddResult = { items: CartItem[]; added: number; reason?: 'limit' | 'full' };

/** Adds to a line (or starts one), never above what can be ordered of the variant (`max`, from the product page) */
export function addItem(items: CartItem[], item: CartItem, max: number): AddResult {
  const limit = Math.min(max, MAX_QTY);
  const existing = items.find((line) => line.variant_id === item.variant_id);
  const before = existing?.qty ?? 0;
  const qty = Math.min(before + Math.max(1, item.qty), limit);
  if (qty <= before) return { items, added: 0, reason: 'limit' };
  if (!existing && items.length >= MAX_LINES) return { items, added: 0, reason: 'full' };
  const line = { ...item, qty };
  return {
    items: existing ? items.map((other) => (other === existing ? line : other)) : [...items, line],
    added: qty - before,
    reason: qty < before + item.qty ? 'limit' : undefined,
  };
}

export const setQty = (items: CartItem[], variantId: number, qty: number): CartItem[] =>
  items.map((line) => (line.variant_id === variantId ? { ...line, qty: clamp(qty, MAX_QTY) } : line));

export const removeItem = (items: CartItem[], variantId: number): CartItem[] => items.filter((line) => line.variant_id !== variantId);

export const countItems = (items: CartItem[]) => items.reduce((sum, line) => sum + line.qty, 0);

/** Whatever was stored, only well-formed lines come back */
export function parseCart(raw: string | null): CartItem[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  return value
    .flatMap((entry): CartItem[] => {
      const line = entry as Partial<CartItem> | null;
      if (!line || !Number.isInteger(line.variant_id) || line.variant_id! < 1 || !Number.isInteger(line.qty) || line.qty! < 1) return [];
      if (seen.has(line.variant_id!)) return [];
      seen.add(line.variant_id!);
      return [
        {
          variant_id: line.variant_id!,
          qty: clamp(line.qty!, MAX_QTY),
          slug: String(line.slug ?? ''),
          name: String(line.name ?? 'Item'),
          variant: String(line.variant ?? ''),
        },
      ];
    })
    .slice(0, MAX_LINES);
}
