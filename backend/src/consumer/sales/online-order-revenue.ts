import { Prisma } from '@prisma/client';
import { toLocalDateString } from '../../common/utils/business-time.util';
import { OutboxService } from '../../outbox/outbox.service';
import { awardOrderPoints, reverseOrderPoints } from '../rewards/order-points';

type Tx = Prisma.TransactionClient;

/**
 * When an online order of the Online Store counts as a sale (PLAN 27.10 decision 1, C7, C8 and 27.11; D-091).
 *
 * A hold-then-deduct order counts while its status is Confirmed or later. Each such spell is a row of
 * `sale_revenue_periods`: reports add the order on the day the spell began and, if it ended on a later business day,
 * take it off on that day, the way a return is taken off. A spell undone on the business day it began never counted,
 * and a spell reopened on the day it ended was never ended: past days therefore never change. `sales.confirmed_at` is
 * the start of the open spell. Every other sale counts from its `sale_date`, as before.
 */
export const COUNTED_ORDER_STATUSES = [
  'CONFIRMED',
  'PROCESSING',
  'READY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export interface SyncRevenueOptions {
  userId: number | null;
  outbox: OutboxService;
  /** The instant of the change; an order created already confirmed counts from its sale date */
  now?: Date;
}

/**
 * Brings the counted spells, reward points and the `sale.created` event of one order in line with its status. Call it
 * inside the transaction that set the status, with the order row locked. Safe to call when nothing changed.
 */
export async function syncOrderRevenue(
  tx: Tx,
  saleId: number,
  { userId, outbox, now = new Date() }: SyncRevenueOptions,
) {
  const order = await tx.sale.findUniqueOrThrow({
    where: { id: saleId },
    select: {
      id: true,
      consumer_id: true,
      branch_id: true,
      customer_id: true,
      sale_number: true,
      sale_type: true,
      total_amount: true,
      is_online_order: true,
      online_order_status: true,
      stock_mode: true,
      deleted_at: true,
    },
  });
  if (
    order.stock_mode !== 'HOLD_THEN_DEDUCT' ||
    order.sale_type !== 'sale' ||
    order.deleted_at
  ) {
    return;
  }

  const counts = COUNTED_ORDER_STATUSES.includes(
    order.online_order_status ?? '',
  );
  const latest = await tx.saleRevenuePeriod.findFirst({
    where: { sale_id: saleId },
    orderBy: { id: 'desc' },
  });
  const open = latest && !latest.reversed_at ? latest : null;
  if (counts === Boolean(open)) return;
  const today = toLocalDateString(now);

  if (open) {
    if (toLocalDateString(open.confirmed_at) === today) {
      await tx.saleRevenuePeriod.delete({ where: { id: open.id } });
    } else {
      await tx.saleRevenuePeriod.update({
        where: { id: open.id },
        data: { reversed_at: now },
      });
    }
    await tx.sale.update({
      where: { id: saleId },
      data: { confirmed_at: null },
    });
    await reverseOrderPoints(tx, order, userId);
    return;
  }

  let confirmedAt = now;
  if (latest?.reversed_at && toLocalDateString(latest.reversed_at) === today) {
    await tx.saleRevenuePeriod.update({
      where: { id: latest.id },
      data: { reversed_at: null },
    });
    confirmedAt = latest.confirmed_at;
  } else {
    await tx.saleRevenuePeriod.create({
      data: {
        consumer_id: order.consumer_id,
        sale_id: saleId,
        confirmed_at: now,
      },
    });
  }
  await tx.sale.update({
    where: { id: saleId },
    data: { confirmed_at: confirmedAt },
  });
  await awardOrderPoints(tx, order, userId);

  // The digital invoice is sent once, when the order is first confirmed
  const key = `sale.created:${saleId}`;
  const announced = await tx.outboxEvent.findUnique({
    where: { idempotency_key: key },
    select: { id: true },
  });
  if (!latest && !announced) {
    await outbox.record(tx, {
      consumerId: order.consumer_id,
      type: 'sale.created',
      aggregateId: saleId,
      payload: {
        sale_id: saleId,
        branch_id: order.branch_id,
        customer_id: order.customer_id,
        is_online_order: order.is_online_order,
      },
      idempotencyKey: key,
    });
  }
}
