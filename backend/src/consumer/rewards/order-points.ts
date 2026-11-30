import { Prisma } from '@prisma/client';
import { RewardsTransactionType } from './dto/rewards-transaction.dto';
import {
  DEFAULT_REWARDS_SETTINGS,
  pointsExpiry,
  pointsForPurchase,
  writePointTransaction,
} from './point-transaction';

type Tx = Prisma.TransactionClient;

/**
 * Reward points of online orders, which start when the order starts to count as a sale and are taken back when it stops
 * (PLAN 27.10 C8, D-091). Both run inside the transaction of the status change.
 */
export interface OrderForPoints {
  id: number;
  consumer_id: number;
  customer_id: number | null;
  sale_number: string;
  total_amount: Prisma.Decimal | number | string;
}

/** What the order has earned and what of it still stands */
async function standing(tx: Tx, order: OrderForPoints) {
  const rows = await tx.rewardsPointTransaction.findMany({
    where: {
      sale_id: order.id,
      consumer_id: order.consumer_id,
      type: { in: ['EARN', 'ADJUSTMENT'] },
    },
    select: { customer_id: true, points: true, type: true },
  });
  const byCustomer = new Map<number, { earned: number; net: number }>();
  for (const row of rows) {
    const total = byCustomer.get(row.customer_id) ?? { earned: 0, net: 0 };
    if (row.type === 'EARN') total.earned += row.points;
    total.net += row.points;
    byCustomer.set(row.customer_id, total);
  }
  return byCustomer;
}

/**
 * Awards the order's points when it starts to count: the same rules as a counter sale, on what the customer has paid
 * themselves by now (cash a delivery partner collects counts as a later settlement, which earns nothing, as for any
 * sale). An order that earned before gets back exactly what was taken, never a second award.
 */
export async function awardOrderPoints(
  tx: Tx,
  order: OrderForPoints,
  userId: number | null,
) {
  if (!order.customer_id) return;
  const before = (await standing(tx, order)).get(order.customer_id);
  if (before && before.earned > 0) {
    const missing = before.earned - before.net;
    if (missing <= 0) return;
    await writePointTransaction(
      tx,
      {
        customer_id: order.customer_id,
        type: RewardsTransactionType.ADJUSTMENT,
        points: missing,
        sale_id: order.id,
        description: `Points re-applied - order #${order.sale_number} confirmed again`,
      },
      order.consumer_id,
      null,
      userId ?? undefined,
    );
    return;
  }

  const rules =
    (await tx.rewardsSettings.findUnique({
      where: { consumer_id: order.consumer_id },
    })) ?? DEFAULT_REWARDS_SETTINGS;
  if (!rules.is_enabled) return;

  const payments = await tx.salePayment.findMany({
    where: {
      sale_id: order.id,
      payment_method: { not: 'DELIVERY_PARTNER' },
    },
    select: { amount: true, payment_method: true },
  });
  const cents = (value: unknown) => Math.round(Number(value) * 100);
  const paid = payments.reduce((sum, p) => sum + cents(p.amount), 0);
  const credit = payments
    .filter((p) => p.payment_method === 'CREDIT')
    .reduce((sum, p) => sum + cents(p.amount), 0);
  const total = cents(order.total_amount);
  if (paid <= 0) return;
  const fullyPaid = paid >= total;
  if (!fullyPaid && rules.earn_on_sale_only) return;
  const base = (fullyPaid ? total : paid) - credit;
  if (base <= 0) return;
  const points = pointsForPurchase(rules, base / 100);
  if (points <= 0) return;

  await writePointTransaction(
    tx,
    {
      customer_id: order.customer_id,
      type: RewardsTransactionType.EARN,
      points,
      sale_id: order.id,
      description: `Earned ${points} points from purchase`,
      reference: `SALE-${order.id}`,
    },
    order.consumer_id,
    pointsExpiry(rules),
    userId ?? undefined,
  );
}

/**
 * Takes back the order's points when it stops counting. Points the customer has already spent cannot be taken below a
 * zero balance; the rest is taken back and the status change still goes through.
 */
export async function reverseOrderPoints(
  tx: Tx,
  order: OrderForPoints,
  userId: number | null,
) {
  for (const [customerId, { net }] of await standing(tx, order)) {
    if (net <= 0) continue;
    // Locked, so the balance read here is the one the movement starts from
    const balance = await tx.$queryRaw<{ total_points: number }[]>`
      SELECT "total_points" FROM "customer_rewards_points"
      WHERE "customer_id" = ${customerId}
      FOR UPDATE`;
    const points = Math.min(net, balance[0]?.total_points ?? 0);
    if (points <= 0) continue;
    await writePointTransaction(
      tx,
      {
        customer_id: customerId,
        type: RewardsTransactionType.ADJUSTMENT,
        points: -points,
        sale_id: order.id,
        description: `Points reversed - order #${order.sale_number} no longer confirmed`,
      },
      order.consumer_id,
      null,
      userId ?? undefined,
    );
  }
}
