import { Prisma } from '@prisma/client';
import { qty as asQty } from '../../../common/utils/quantity';

type BatchStock = { quantity: number; reserved_quantity: number };
type BatchStockRow = {
  quantity: Prisma.Decimal;
  reserved_quantity: Prisma.Decimal;
};

/** The row an UPDATE ... RETURNING gave (numeric columns come back as Decimal) as plain numbers */
const stockOf = (row: BatchStockRow | undefined): BatchStock | null =>
  row
    ? {
        quantity: asQty(row.quantity),
        reserved_quantity: asQty(row.reserved_quantity),
      }
    : null;
type Db = Prisma.TransactionClient;

// Each helper is a single conditional UPDATE, so the availability check and the
// stock change happen atomically. A read-then-update (even inside a transaction
// at READ COMMITTED) lets two concurrent requests both see the last unit and
// both take it. A null result means the batch did not have enough stock.

/** Removes `qty` from on-hand stock, never dipping into reserved units. */
export async function takeAvailableStock(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "quantity" = "quantity" - ${qty}::numeric, "updated_at" = NOW()
    WHERE "id" = ${batchId} AND "quantity" - "reserved_quantity" >= ${qty}::numeric
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}

/** Sets aside `qty` unreserved units for a later delivery. */
export async function reserveAvailableStock(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "reserved_quantity" = "reserved_quantity" + ${qty}::numeric, "updated_at" = NOW()
    WHERE "id" = ${batchId} AND "quantity" - "reserved_quantity" >= ${qty}::numeric
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}

/** Gives back `qty` reserved units without touching on-hand stock; null when fewer than `qty` are reserved. */
export async function releaseReservedStock(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "reserved_quantity" = "reserved_quantity" - ${qty}::numeric, "updated_at" = NOW()
    WHERE "id" = ${batchId} AND "reserved_quantity" >= ${qty}::numeric
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}

/** Puts `qty` units back on the shelf as free stock (an order that had gone out came back). */
export async function restockOnHand(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "quantity" = "quantity" + ${qty}::numeric, "updated_at" = NOW()
    WHERE "id" = ${batchId}
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}

/** Puts `qty` units back and sets the same units aside: a deduction turned back into a hold. */
export async function restockOnHandAsReserved(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "quantity" = "quantity" + ${qty}::numeric,
        "reserved_quantity" = "reserved_quantity" + ${qty}::numeric,
        "updated_at" = NOW()
    WHERE "id" = ${batchId}
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}

/** Ships `qty` previously reserved units: drops both on-hand and reserved. */
export async function takeReservedStock(
  db: Db,
  batchId: number,
  qty: number,
): Promise<BatchStock | null> {
  const rows = await db.$queryRaw<BatchStockRow[]>`
    UPDATE "inventory_batches"
    SET "quantity" = "quantity" - ${qty}::numeric,
        "reserved_quantity" = "reserved_quantity" - ${qty}::numeric,
        "updated_at" = NOW()
    WHERE "id" = ${batchId}
      AND "reserved_quantity" >= ${qty}::numeric
      AND "quantity" >= ${qty}::numeric
    RETURNING "quantity", "reserved_quantity"`;
  return stockOf(rows[0]);
}
