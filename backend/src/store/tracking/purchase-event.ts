import { createHash } from 'node:crypto';

/**
 * The id of an order's Purchase event, the same in the browser Pixel and the Conversions API so Meta counts it once. It is
 * made from the shop and the sale, so every retry and every route (checkout, payment return) gives the same one, and it
 * does not show visitors our internal ids.
 */
export function purchaseEventId(consumerId: number, saleId: number): string {
  const digest = createHash('sha256')
    .update(`purchase:${consumerId}:${saleId}`)
    .digest('hex');
  return `purchase_${digest.slice(0, 32)}`;
}
