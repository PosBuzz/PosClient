import { BadRequestException } from '@nestjs/common';
import { Prisma, SaleStockState } from '@prisma/client';
import {
  releaseReservedStock,
  reserveAvailableStock,
  restockOnHand,
  restockOnHandAsReserved,
  takeAvailableStock,
  takeReservedStock,
} from '../inventory/utils/stock-mutation.util';
import { startOfToday } from '../inventory/utils/batch-location.util';
import { asQty, Decimalish } from '../../common/utils/quantity';

type Tx = Prisma.TransactionClient;

/**
 * Stock of a web or staff-made online order in the Online branch (docs/online-store/PLAN.md 27.9, Step 5b, D-089).
 *
 * A HOLD_THEN_DEDUCT order keeps its stock in exactly one of three places, stored in `sales.stock_state`:
 * HELD (`reserved_quantity` raised), OUT (`quantity` and `reserved_quantity` lowered, audit SALE_OUT) or NONE (nothing
 * set aside, nothing taken). The status says where it should be (`desiredStockState`); `moveOnlineOrderStock` moves it
 * there along the batches the order was allocated from. Every move is one conditional UPDATE per batch, so a batch can
 * never go below zero reserved or reserve more than it holds, and the caller's transaction undoes the whole move when
 * one batch is short. LEGACY_DEDUCTED sales never come through here.
 */

/** The statuses in which an order still holds its stock; Out for delivery has taken it out */
export const HOLDING_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'READY',
] as const;
const OUT_STATUSES = ['OUT_FOR_DELIVERY', 'DELIVERED'];
const GONE_STATUSES = ['CANCELLED', 'RETURNED'];

/** Where the stock of an order with this status belongs. A PENDING order whose hold expired holds nothing. */
export function desiredStockState(
  status: string | null | undefined,
  holdExpiredAt: Date | null | undefined,
): SaleStockState {
  if (status && OUT_STATUSES.includes(status)) return 'OUT';
  if (status && GONE_STATUSES.includes(status)) return 'NONE';
  if (holdExpiredAt) return 'NONE';
  return 'HELD';
}

export type OrderForStock = {
  id: number;
  consumer_id: number;
  branch_id: number;
  sale_number: string;
  user_id: number | null;
  stock_state: SaleStockState | null;
  items: {
    id: number;
    variant_id: number;
    batch_id: number | null;
    quantity: Decimalish;
    batch_allocations: { batch_id: number | null; quantity: Decimalish }[];
  }[];
};

export const orderForStockSelect = {
  id: true,
  consumer_id: true,
  branch_id: true,
  sale_number: true,
  user_id: true,
  stock_state: true,
  items: {
    select: {
      id: true,
      variant_id: true,
      batch_id: true,
      quantity: true,
      batch_allocations: { select: { batch_id: true, quantity: true } },
    },
  },
} satisfies Prisma.SaleSelect;

/** The batches a line took its units from (lines saved before allocations fall back to their one batch) */
function legsOf(item: OrderForStock['items'][number]) {
  const legs = item.batch_allocations.length
    ? item.batch_allocations
    : [{ batch_id: item.batch_id, quantity: item.quantity }];
  return legs.flatMap((leg) =>
    leg.batch_id
      ? [{ batch_id: leg.batch_id, quantity: asQty(leg.quantity) }]
      : [],
  );
}

export interface MoveOptions {
  /** Audit event for units put back after they went out (the delete path keeps SALE_DELETE_IN) */
  restockEvent?: 'ONLINE_RESTOCK_IN' | 'SALE_DELETE_IN';
  /** Audit event for units taken out of free stock (the restore path keeps SALE_RESTORE_OUT) */
  takeEvent?: 'SALE_OUT' | 'SALE_RESTORE_OUT';
  /** Plain-language reason for the audit note, for example "status changed to Cancelled" */
  reason?: string;
  /** The error shown when a batch cannot cover the move */
  shortMessage?: string;
  /** A status change that sets released stock aside again must not use a batch that has expired since */
  refuseExpired?: boolean;
}

/**
 * Moves the stock of one HOLD_THEN_DEDUCT order to `to`. The caller holds the order row locked (`FOR UPDATE`) in `tx`.
 * Does nothing when the stock is already there. Throws a BadRequestException (plain message) when a batch is short; the
 * caller's transaction then rolls everything back, so no half move is ever left.
 */
export async function moveOnlineOrderStock(
  tx: Tx,
  order: OrderForStock,
  to: SaleStockState,
  userId: number | null,
  options: MoveOptions = {},
): Promise<void> {
  const from = order.stock_state;
  if (!from) {
    throw new Error(
      `Sale ${order.id} is not a hold-then-deduct order; its stock cannot be moved here.`,
    );
  }
  if (from === to) return;

  // Claim the move first, so a concurrent move of the same order cannot move the stock twice
  const claimed = await tx.sale.updateMany({
    where: { id: order.id, stock_state: from },
    data: { stock_state: to },
  });
  if (claimed.count !== 1) {
    throw new BadRequestException(
      'The order changed while it was saved. Try again.',
    );
  }

  const actor = userId ?? order.user_id;
  // Holds and releases move no on-hand stock, so they write no audit row
  if ((from === 'OUT' || to === 'OUT') && actor === null) {
    throw new BadRequestException(
      'A staff user is needed to take stock out or put it back.',
    );
  }
  const short = () =>
    new BadRequestException(
      options.shortMessage ??
        `Not enough stock left in the Online branch for order ${order.sale_number}. Add stock or edit the order first.`,
    );
  const why = options.reason ? ` (${options.reason})` : '';

  // Setting released stock aside again is a new commitment, and an expired batch is never sold (D-077)
  if (options.refuseExpired && from === 'NONE') {
    const ids = order.items.flatMap((item) =>
      legsOf(item).map((leg) => leg.batch_id),
    );
    const expired = await tx.inventoryBatch.findFirst({
      where: { id: { in: ids }, expiry_date: { lt: startOfToday() } },
      select: { id: true },
    });
    if (expired) {
      throw new BadRequestException(
        `A batch set aside for order ${order.sale_number} has expired. Place a new order for this customer.`,
      );
    }
  }

  for (const item of order.items) {
    for (const leg of legsOf(item)) {
      let after: number | null = null;
      let event:
        | Prisma.InventoryAuditLogUncheckedCreateInput['event_type']
        | null = null;
      let delta = 0;
      let note = '';
      if (from === 'HELD' && to === 'OUT') {
        const row = await takeReservedStock(tx, leg.batch_id, leg.quantity);
        if (!row) throw short();
        after = row.quantity;
        event = 'SALE_OUT';
        delta = -leg.quantity;
        note = `Online order #${order.sale_number} went out for delivery${why} - Qty: ${leg.quantity}`;
      } else if (from === 'HELD' && to === 'NONE') {
        if (!(await releaseReservedStock(tx, leg.batch_id, leg.quantity))) {
          throw short();
        }
      } else if (from === 'NONE' && to === 'HELD') {
        if (!(await reserveAvailableStock(tx, leg.batch_id, leg.quantity))) {
          throw short();
        }
      } else if (from === 'NONE' && to === 'OUT') {
        const row = await takeAvailableStock(tx, leg.batch_id, leg.quantity);
        if (!row) throw short();
        after = row.quantity;
        event = options.takeEvent ?? 'SALE_OUT';
        delta = -leg.quantity;
        note = `Online order #${order.sale_number} stock taken out${why} - Qty: ${leg.quantity}`;
      } else if (from === 'OUT' && to === 'NONE') {
        const row = await restockOnHand(tx, leg.batch_id, leg.quantity);
        if (!row) throw short();
        after = row.quantity;
        event = options.restockEvent ?? 'ONLINE_RESTOCK_IN';
        delta = leg.quantity;
        note = `Online order #${order.sale_number} stock put back${why} - Qty: ${leg.quantity}`;
      } else {
        // OUT -> HELD: the deduction turns back into a hold, one audited correction
        const row = await restockOnHandAsReserved(
          tx,
          leg.batch_id,
          leg.quantity,
        );
        if (!row) throw short();
        after = row.quantity;
        event = 'ONLINE_RESTOCK_IN';
        delta = leg.quantity;
        note = `Online order #${order.sale_number} moved back to a hold${why} - Qty: ${leg.quantity}`;
      }
      if (event && after !== null) {
        await tx.inventoryAuditLog.create({
          data: {
            consumer_id: order.consumer_id,
            branch_id: order.branch_id,
            variant_id: item.variant_id,
            batch_id: leg.batch_id,
            inventoryBatchId: leg.batch_id,
            event_type: event,
            quantity_delta: delta,
            quantity_after: after,
            reference_id: item.id,
            reference_type: 'sale_items',
            notes: note,
            created_by_user_id: actor!,
          },
        });
      }
    }
  }
}

/** Loads the order (row locked by the caller) and moves its stock; the one entry point for status, delete and expiry */
export async function moveOnlineOrderStockById(
  tx: Tx,
  saleId: number,
  to: SaleStockState,
  userId: number | null,
  options: MoveOptions = {},
): Promise<void> {
  const order = await tx.sale.findUniqueOrThrow({
    where: { id: saleId },
    select: orderForStockSelect,
  });
  await moveOnlineOrderStock(tx, order, to, userId, options);
}
