import { calculateTaxAndTotal } from '../consumer/sales/utils/sale-pricing.util';
import { MAX_PER_ORDER } from './store-stock';
import type { StoreImage } from './store-image';

/** Money in whole poisha (integers) inside the server; a `Money` string with two decimals on the wire */
export const toPoisha = (value: number | string | { toString(): string }) =>
  Math.round(Number(value.toString()) * 100);

export const money = (poisha: number): string => (poisha / 100).toFixed(2);

/** `৳350` or `৳1,250.50`: the way a visitor reads an amount in a message */
export function takaText(poisha: number): string {
  const whole = poisha % 100 === 0;
  const text = (poisha / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `৳${text}`;
}

export type DeliveryArea = 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA';

export interface DeliveryRules {
  insideDhaka: number; // poisha
  outsideDhaka: number;
  freeOver: number | null;
  freeOverScope: 'ALL' | 'INSIDE_DHAKA';
}

export interface QuoteInputLine {
  variantId: number;
  productId: number;
  productSlug: string;
  productName: string;
  variantName: string;
  image: StoreImage | null;
  unitPrice: number; // poisha: the website price, else the regular price
  taxPercent: number;
  taxMethod: string;
  qty: number;
  sellable: number;
  /** 0.5 for a product sold by weight or volume (1.5 kg); absent for whole numbers */
  qtyStep?: number;
}

export interface PromoResult {
  /** poisha, already limited by the engine's own caps */
  discount: number;
  label: string;
  matchedVariantIds: number[];
  promotionId: number;
  /** Set when the discount comes from a promo code the customer typed */
  promoCode?: string;
}

export interface QuoteMessage {
  kind: 'info' | 'warning' | 'error';
  text: string;
  variant_id?: number;
}

export interface QuotedLine {
  variantId: number;
  productId: number;
  productSlug: string;
  productName: string;
  variantName: string;
  image: StoreImage | null;
  unitPrice: number;
  qty: number;
  qtyStep?: number;
  /** price times quantity plus exclusive tax (the POS line total, before any promotion) */
  lineTotal: number;
  tax: number;
  /** this line's share of the promotion discount */
  discount: number;
  available: boolean;
  maxQty: number;
}

export interface QuoteResult {
  lines: QuotedLine[];
  subtotal: number; // sum of line totals
  discount: number;
  discountLabel: string | null;
  promotionId: number | null;
  /** The promo code that gave the discount, when one did */
  promoCode: string | null;
  delivery: number;
  deliveryFree: boolean;
  tax: number;
  total: number;
  canOrder: boolean;
  messages: QuoteMessage[];
}

const lineName = (line: { productName: string; variantName: string }) =>
  line.variantName && line.variantName !== line.productName
    ? `${line.productName} (${line.variantName})`
    : line.productName;

/** Merges repeated variants and keeps the first-seen order */
export function mergeCartLines<T extends { variant_id: number; qty: number }>(
  items: T[],
): Array<{ variant_id: number; qty: number }> {
  const merged = new Map<number, number>();
  for (const item of items) {
    merged.set(item.variant_id, (merged.get(item.variant_id) ?? 0) + item.qty);
  }
  return [...merged].map(([variant_id, qty]) => ({ variant_id, qty }));
}

/** Spreads `total` over `weights` in whole poisha; the parts add up to exactly `total` (largest remainder, ties to the first) */
export function spreadPoisha(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index] += 1;
    left -= 1;
  }
  return parts;
}

/** Delivery fee for an order whose items cost `afterDiscount` poisha */
export function deliveryFee(
  afterDiscount: number,
  area: DeliveryArea,
  rules: DeliveryRules,
): { fee: number; free: boolean } {
  const scopeMatches = rules.freeOverScope === 'ALL' || area === 'INSIDE_DHAKA';
  if (
    rules.freeOver !== null &&
    scopeMatches &&
    afterDiscount >= rules.freeOver
  ) {
    return { fee: 0, free: true };
  }
  return {
    fee: area === 'INSIDE_DHAKA' ? rules.insideDhaka : rules.outsideDhaka,
    free: false,
  };
}

/**
 * The server's own price for a cart: line totals from the catalogue, the promotion the engine already approved, the delivery
 * fee and the plain-language messages. Pure: no database, no clock. Nothing the browser sends but variant and quantity is used.
 */
export function buildQuote(input: {
  lines: QuoteInputLine[];
  area: DeliveryArea;
  delivery: DeliveryRules;
  promo: PromoResult | null;
  /** plain messages from the promotion step (for example "Spend ৳350 more to get Eid offer.") */
  promoMessages?: QuoteMessage[];
}): QuoteResult {
  const messages: QuoteMessage[] = [];
  let addedTax = 0;
  const lines: QuotedLine[] = input.lines.map((line) => {
    const calc = calculateTaxAndTotal(
      line.unitPrice / 100,
      line.qty,
      line.taxPercent,
      line.taxMethod,
    );
    const lineTotal = toPoisha(calc.line_total);
    // Tax added on top of the shown price (an inclusive product's line total is just price times quantity)
    addedTax += lineTotal - Math.round(line.unitPrice * line.qty);
    const maxQty = Math.max(0, Math.min(line.sellable, MAX_PER_ORDER));
    const available = line.qty <= maxQty;
    if (!available) {
      if (line.sellable <= 0) {
        messages.push({
          kind: 'error',
          text: `${lineName(line)} is out of stock.`,
          variant_id: line.variantId,
        });
      } else if (line.sellable <= MAX_PER_ORDER) {
        messages.push({
          kind: 'error',
          text: `Only ${line.sellable} left of ${lineName(line)}.`,
          variant_id: line.variantId,
        });
      } else {
        messages.push({
          kind: 'error',
          text: `You can order up to ${MAX_PER_ORDER} of ${lineName(line)}.`,
          variant_id: line.variantId,
        });
      }
    }
    return {
      variantId: line.variantId,
      productId: line.productId,
      productSlug: line.productSlug,
      productName: line.productName,
      variantName: line.variantName,
      image: line.image,
      unitPrice: line.unitPrice,
      qty: line.qty,
      ...(line.qtyStep ? { qtyStep: line.qtyStep } : {}),
      lineTotal,
      tax: toPoisha(calc.tax_amount),
      discount: 0,
      available,
      maxQty,
    };
  });

  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  let discount = 0;
  if (input.promo && input.promo.discount > 0) {
    discount = Math.min(input.promo.discount, subtotal);
    const matched = lines.filter((line) =>
      input.promo!.matchedVariantIds.includes(line.variantId),
    );
    const parts = spreadPoisha(
      discount,
      matched.map((line) => line.lineTotal),
    );
    matched.forEach((line, index) => {
      line.discount = parts[index];
    });
    // The engine's matched lines carry the whole discount; if none matched, spread over all lines
    if (!matched.length) {
      const all = spreadPoisha(
        discount,
        lines.map((line) => line.lineTotal),
      );
      lines.forEach((line, index) => {
        line.discount = all[index];
      });
    }
    messages.push({
      kind: 'info',
      text: input.promo.promoCode
        ? `Code ${input.promo.promoCode} applied (${input.promo.label}): you save ${takaText(discount)}.`
        : `${input.promo.label}: you save ${takaText(discount)}.`,
    });
  }
  for (const message of input.promoMessages ?? []) messages.push(message);
  if (addedTax > 0) {
    messages.push({
      kind: 'info',
      text: `Item totals include ${takaText(addedTax)} tax.`,
    });
  }

  const afterDiscount = subtotal - discount;
  const { fee, free } = deliveryFee(afterDiscount, input.area, input.delivery);
  if (
    !free &&
    input.delivery.freeOver !== null &&
    (input.delivery.freeOverScope === 'ALL' || input.area === 'INSIDE_DHAKA') &&
    lines.length > 0
  ) {
    messages.push({
      kind: 'info',
      text: `Spend ${takaText(input.delivery.freeOver - afterDiscount)} more for free delivery.`,
    });
  }

  const tax = lines.reduce((sum, line) => sum + line.tax, 0);
  return {
    lines,
    subtotal,
    discount,
    discountLabel: discount > 0 ? input.promo!.label : null,
    promotionId: discount > 0 ? input.promo!.promotionId : null,
    promoCode: discount > 0 ? (input.promo!.promoCode ?? null) : null,
    delivery: fee,
    deliveryFree: free,
    tax,
    total: afterDiscount + fee,
    canOrder: lines.length > 0 && lines.every((line) => line.available),
    messages,
  };
}
