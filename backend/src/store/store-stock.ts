import { Prisma } from '@prisma/client';
import { isBatchExpired } from '../consumer/inventory/utils/batch-location.util';
import { asQty } from '../common/utils/quantity';

export type StockStatus = 'IN_STOCK' | 'FEW_LEFT' | 'OUT_OF_STOCK';

export interface StockInfo {
  status: StockStatus;
  label: string;
  left: number | null;
  max_per_order: number;
}

/** Most units one order may hold of a variant, whatever the shelf holds */
export const MAX_PER_ORDER = 20;

/**
 * What the storefront says about a variant. `sellable` is quantity minus reserved without expired batches (D-077); the real
 * count is only shown at or below the shop's few-left threshold ("Only 3 left"), never above it.
 */
export function stockInfo(
  sellable: number,
  fewLeftThreshold: number,
  /** The unit allows decimals (kg): the real amount counts, not whole units only */
  decimals = false,
): StockInfo {
  const units = decimals
    ? Math.max(0, Math.round(sellable * 1000) / 1000)
    : Math.max(0, Math.floor(sellable));
  const max = Math.min(units, MAX_PER_ORDER);
  if (units === 0) {
    return {
      status: 'OUT_OF_STOCK',
      label: 'Out of stock',
      left: null,
      max_per_order: 0,
    };
  }
  if (fewLeftThreshold > 0 && units <= fewLeftThreshold) {
    return {
      status: 'FEW_LEFT',
      label: `Only ${units} left`,
      left: units,
      max_per_order: max,
    };
  }
  return {
    status: 'IN_STOCK',
    label: 'In stock',
    left: null,
    max_per_order: max,
  };
}

/**
 * A product is in stock when any variant is, and "few left" only when no variant has plenty. `max_per_order` is that of
 * the best-stocked variant, because a cart line is always one variant.
 */
export function combineStock(infos: StockInfo[]): StockInfo {
  const plenty = infos.filter((info) => info.status === 'IN_STOCK');
  if (plenty.length) {
    return plenty.reduce((a, b) => (b.max_per_order > a.max_per_order ? b : a));
  }
  const few = infos.filter((info) => info.status === 'FEW_LEFT');
  if (few.length) {
    return few.reduce((a, b) => (b.left! > a.left! ? b : a));
  }
  return stockInfo(0, 0);
}

/**
 * Sellable units per variant in one branch (the shop's Online branch): quantity minus reserved, expired batches left out.
 * A variant with no batch is simply absent from the map (0 units).
 */
export async function sellableByVariant(
  db: Pick<Prisma.TransactionClient, 'inventoryBatch'>,
  branchId: number,
  variantIds: number[],
  now: Date = new Date(),
): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (!variantIds.length) return result;
  const batches = await db.inventoryBatch.findMany({
    where: { branch_id: branchId, variant_id: { in: variantIds } },
    select: {
      variant_id: true,
      quantity: true,
      reserved_quantity: true,
      expiry_date: true,
    },
  });
  for (const batch of batches) {
    if (isBatchExpired(batch, now)) continue;
    const free = asQty(batch.quantity) - asQty(batch.reserved_quantity);
    if (free <= 0) continue;
    result.set(batch.variant_id, (result.get(batch.variant_id) ?? 0) + free);
  }
  return result;
}
