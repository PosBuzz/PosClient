import { Prisma, PaymentMethodEnum } from '@prisma/client';
import { writeOutboxEvent } from '../../outbox/outbox.service';

type Tx = Prisma.TransactionClient;

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

export type RecordOutcome =
  | {
      recorded: true;
      paymentId: number;
      paymentStatus: 'paid' | 'partial';
      receivedCents: number;
    }
  | {
      recorded: false;
      reason: 'ORDER_CLOSED' | 'OVER_PAYMENT' | 'ALREADY_PAID' | 'NOT_FOUND';
    };

/**
 * Puts money a customer paid on a web order: one `sale_payments` row and the order's `received_amount`,
 * `payment_status` and the cash a delivery partner still has to collect (`cod_amount`), together, under a row lock on the
 * sale (the same discipline as `PaymentsService.makePayment`, D-091). Money counts when received, so reports see it at once
 * (an order not yet confirmed shows it as an advance); the order itself still counts from Confirmed.
 * Refuses, without writing, an order that is cancelled, returned or deleted, one already paid in full and an amount over
 * what is still owed, so a payment never leaves an order with more received than its total. A recorded payment writes the
 * `payment.paid` outbox event in the same transaction.
 */
export async function recordOrderPayment(
  tx: Tx,
  input: {
    consumerId: number;
    saleId: number;
    amountCents: number;
    method: PaymentMethodEnum;
    reference: string;
  },
): Promise<RecordOutcome> {
  const rows = await tx.$queryRaw<
    {
      total_amount: Prisma.Decimal;
      received_amount: Prisma.Decimal;
      cod_amount: Prisma.Decimal;
      payment_status: string;
      stock_mode: string;
      online_order_status: string | null;
      deleted_at: Date | null;
      delivery_partner_id: number | null;
    }[]
  >`SELECT "total_amount", "received_amount", "cod_amount", "payment_status", "stock_mode", "online_order_status", "deleted_at", "delivery_partner_id"
      FROM "sales" WHERE "id" = ${input.saleId} AND "consumer_id" = ${input.consumerId} AND "sale_type" = 'sale' FOR UPDATE`;
  const sale = rows[0];
  if (!sale) return { recorded: false, reason: 'NOT_FOUND' };
  if (
    sale.deleted_at ||
    sale.payment_status === 'cancelled' ||
    ['CANCELLED', 'RETURNED'].includes(sale.online_order_status ?? '')
  ) {
    return { recorded: false, reason: 'ORDER_CLOSED' };
  }
  const total = cents(sale.total_amount);
  const received = cents(sale.received_amount);
  if (received >= total) return { recorded: false, reason: 'ALREADY_PAID' };
  if (input.amountCents <= 0 || input.amountCents > total - received) {
    return { recorded: false, reason: 'OVER_PAYMENT' };
  }
  const payment = await tx.salePayment.create({
    data: {
      sale_id: input.saleId,
      payment_method: input.method,
      amount: input.amountCents / 100,
      reference: input.reference.slice(0, 120),
    },
  });
  const next = received + input.amountCents;
  const paymentStatus = next >= total ? 'paid' : 'partial';
  // Cash a courier still has to collect is what is left unpaid, but never more than it was told to collect. Once a partner
  // is assigned the delivery-partner ledger owns that figure (it sets it to what the customer still owes), so it is left alone.
  const cod =
    sale.delivery_partner_id === null
      ? Math.min(cents(sale.cod_amount), Math.max(0, total - next))
      : cents(sale.cod_amount);
  await tx.sale.update({
    where: { id: input.saleId },
    data: {
      received_amount: next / 100,
      payment_status: paymentStatus,
      cod_amount: cod / 100,
    },
  });
  // The order-message handler tells the customer about the first payment of the order (D-111). Same transaction as the
  // money: a payment that rolls back sends nothing, and the key makes a repeat harmless.
  await writeOutboxEvent(tx, {
    consumerId: input.consumerId,
    type: 'payment.paid',
    aggregateId: payment.id,
    payload: {
      sale_id: input.saleId,
      payment_id: payment.id,
      method: input.method,
    },
    idempotencyKey: `payment.paid:${payment.id}`,
  });
  return {
    recorded: true,
    paymentId: payment.id,
    paymentStatus,
    receivedCents: next,
  };
}
