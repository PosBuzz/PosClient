import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Money given back to the customer when a web order was cancelled with "refund to the gateway" (D-134). It is kept apart from
 * Returns refunds (those have a return of their own and already appear as return payments) and from refunds of money that was
 * never on the books (a duplicate payment): only refunds the cancellation record points at count here.
 *
 * Which day a refund belongs to: the day the gateway confirmed it (the day the refund row last changed to DONE). A refund that
 * is still pending is not subtracted anywhere; it is reported as a pending note on the day it was requested. A failed refund, and
 * a cancellation whose gateway refund never started, change no figure.
 */
export interface DateWindow {
  gte: Date;
  lte: Date;
}

export interface CancelRefund {
  refund_id: number;
  sale_id: number;
  amount: number;
  /** The order was counted as a sale at some point (it has a counted spell), so its money is in the "collected" of sales */
  was_counted: boolean;
}

export interface CancelRefunds {
  confirmed: CancelRefund[];
  pending: CancelRefund[];
}

type Row = {
  refund_id: number;
  sale_id: number;
  amount: number;
  status: string;
  was_counted: boolean;
};

export async function cancelRefundsIn(
  prisma: Pick<PrismaService, '$queryRaw'>,
  consumerId: number,
  window: DateWindow,
  branchId?: number,
): Promise<CancelRefunds> {
  const branch = branchId
    ? Prisma.sql`AND s.branch_id = ${branchId}`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT r.id AS refund_id,
           s.id AS sale_id,
           r.amount::float8 AS amount,
           r.status::text AS status,
           EXISTS (SELECT 1 FROM sale_revenue_periods p WHERE p.sale_id = s.id) AS was_counted
    FROM online_order_cancellations c
    JOIN payment_refunds r ON r.id = c.refund_id AND r.consumer_id = c.consumer_id
    JOIN payment_attempts a ON a.id = r.attempt_id
    JOIN sales s ON s.id = a.sale_id AND s.id = c.sale_id
    WHERE c.consumer_id = ${consumerId}
      AND r.return_id IS NULL
      AND s.deleted_at IS NULL
      ${branch}
      AND (
        (r.status = 'DONE' AND r.updated_at BETWEEN ${window.gte} AND ${window.lte})
        OR (r.status = 'PENDING' AND r.created_at BETWEEN ${window.gte} AND ${window.lte})
      )
    ORDER BY r.id`;
  const pick = (status: string): CancelRefund[] =>
    rows
      .filter((row) => row.status === status)
      .map((row) => ({
        refund_id: row.refund_id,
        sale_id: row.sale_id,
        amount: Number(row.amount),
        was_counted: row.was_counted,
      }));
  return { confirmed: pick('DONE'), pending: pick('PENDING') };
}

export const sumRefunds = (list: CancelRefund[], countedOnly = false) =>
  list
    .filter((row) => !countedOnly || row.was_counted)
    .reduce((total, row) => total + row.amount, 0);
