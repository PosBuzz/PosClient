import { PrismaClient } from '@prisma/client';
import { Boot, World } from './domain';
import { figuresShop, sellAt } from './figures';
import { DashboardService } from '../../src/consumer/dashboard/services/dashboard.service';
import { BusinessReportPdfService } from '../../src/consumer/sales/services/business-report-pdf.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { at, iso } from '../integration/reports/scenario';

/**
 * Web orders as the reports see them (D-134). The shop's first branch is its Online branch, so an order is held until
 * Confirmed. The order is placed through the sales service; what a gateway would write (an ONLINE_GATEWAY payment, the
 * payment attempt, the cancellation record and the refund) is written here directly, pinned to the scenario instants.
 * The gateway flow itself is covered by the store payment specs.
 */
export type Shop = Awaited<ReturnType<typeof figuresShop>>;

let attempts = 0;

export function webOrders(
  db: PrismaClient,
  boot: Boot,
  w: World,
  shop: Shop,
  sales: SalesService,
) {
  const consumerId = () => w.tenant.consumer.id;
  const userId = () => w.tenant.adminUser.id;
  const move = (id: number, status: string, day: string, time = '10:00') =>
    at(iso(time, day), () =>
      sales.updateOnlineOrderStatus(
        id,
        { status } as never,
        consumerId(),
        userId(),
      ),
    );

  /** Two units at 100 each (payment is the whole 200 by default), placed at 09:00 of `day` */
  async function place(
    day: string,
    opts: {
      pay?: 'gateway' | 'cod' | number;
      qty?: number;
      confirmOn?: string;
    } = {},
  ) {
    const pay = opts.pay ?? 'gateway';
    const qty = opts.qty ?? 2;
    const amount = pay === 'cod' ? 0 : pay === 'gateway' ? qty * 100 : pay;
    const sale = await sellAt(
      db,
      boot,
      w,
      [{ variant: shop.variant, qty }],
      { customer_id: shop.customer.id, is_online_order: true },
      amount || null,
      day,
    );
    await db.onlineOrderMeta.create({
      data: {
        consumer_id: consumerId(),
        sale_id: sale.id,
        source: 'WEB',
        payment_method: pay === 'cod' ? 'COD' : 'ONLINE',
        idempotency_key: `web-order-${sale.id}-0000000000`,
      },
    });
    if (pay !== 'cod') {
      await db.$executeRaw`UPDATE sale_payments SET payment_method = 'ONLINE_GATEWAY' WHERE sale_id = ${sale.id}`;
      attempts += 1;
      await db.paymentAttempt.create({
        data: {
          id: `attempt-${attempts}-${sale.id}`,
          consumer_id: consumerId(),
          sale_id: sale.id,
          gateway: 'SSLCOMMERZ',
          mode: 'SANDBOX',
          amount,
          status: 'PAID',
        },
      });
    }
    if (opts.confirmOn) await move(sale.id, 'CONFIRMED', opts.confirmOn);
    return sale;
  }

  /**
   * What cancelling with "refund to the gateway" leaves behind: the order cancelled on `day`, a cancellation record and a
   * refund of everything paid in the given state, whose last change (its confirmation, when DONE) was at `at`.
   */
  async function cancelAndRefund(
    saleId: number,
    day: string,
    state: 'DONE' | 'PENDING' | 'FAILED' | 'NOT_STARTED',
    opts: { amount?: number; time?: string; confirmedDay?: string } = {},
  ) {
    await move(saleId, 'CANCELLED', day, opts.time ?? '10:00');
    const attempt = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: saleId },
    });
    const amount = opts.amount ?? Number(attempt.amount);
    const stamp = new Date(iso(opts.time ?? '10:00', day));
    let refundId: number | null = null;
    if (state !== 'NOT_STARTED') {
      const refund = await db.paymentRefund.create({
        data: {
          consumer_id: consumerId(),
          attempt_id: attempt.id,
          amount,
          status: state,
        },
      });
      refundId = refund.id;
      const confirmed = new Date(
        iso(opts.time ?? '10:00', opts.confirmedDay ?? day),
      );
      await db.$executeRaw`UPDATE payment_refunds SET created_at = ${stamp}, updated_at = ${confirmed} WHERE id = ${refund.id}`;
    }
    await db.onlineOrderCancellation.create({
      data: {
        consumer_id: consumerId(),
        sale_id: saleId,
        user_id: userId(),
        choice: 'REFUND_TO_GATEWAY',
        received_amount: Number(attempt.amount),
        refund_amount: amount,
        refund_id: refundId,
        refund_status: state,
        created_at: stamp,
      },
    });
  }

  /** A return of one unit of a dispatched order, refunded in cash from the till on `day` */
  async function returnOne(saleId: number, day: string, time = '11:00') {
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: saleId },
    });
    const batch = await db.inventoryBatch.findFirstOrThrow({
      where: { variant_id: shop.variant.id },
      orderBy: { id: 'asc' },
    });
    const made: { id: number } = await at(iso(time, day), () =>
      boot.get(ReturnService).create(consumerId(), userId(), {
        original_sale_id: saleId,
        branch_id: w.tenant.branches[0].id,
        items: [
          {
            sale_item_id: item.id,
            variant_id: shop.variant.id,
            batch_id: batch.id,
            quantity: 1,
          },
        ],
        payments: [{ payment_method: 'CASH', amount: 100 }],
      } as never),
    );
    const stamp = new Date(iso(time, day));
    await db.$executeRaw`UPDATE returns SET return_date = ${stamp}, created_at = ${stamp} WHERE id = ${made.id}`;
    await db.$executeRaw`UPDATE return_payments SET created_at = ${stamp} WHERE return_id = ${made.id}`;
    return made;
  }

  /** The money figures of every report surface for `day` (and the month of that day) */
  async function surfaces(day: string) {
    const eod = await at(iso('18:00', day), () =>
      sales.getEODReport(consumerId(), { date: day }),
    );
    const month = await at(iso('18:00', day), () =>
      sales.getEODReport(consumerId(), { date: day, period: 'month' } as never),
    );
    const dash = await at(iso('18:00', day), () =>
      boot.get(DashboardService).getAnalytics(consumerId(), {}),
    );
    const dashMonth = await at(iso('18:00', day), () =>
      boot.get(DashboardService).getAnalytics(consumerId(), {
        payment_period: 'monthly',
      } as never),
    );
    const stats = await at(iso('18:00', day), () =>
      sales.getSalesStats(consumerId()),
    );
    const online = await at(iso('18:00', day), () =>
      sales.getOnlineOrderStats(consumerId()),
    );
    const list = await at(iso('18:00', day), () =>
      sales.findAll({}, consumerId()),
    );
    return { eod, month, dash, dashMonth, stats, online, list };
  }

  async function pdfOf(day: string) {
    const eod = await at(iso('18:00', day), () =>
      sales.getEODReport(consumerId(), { date: day }),
    );
    return boot
      .get(BusinessReportPdfService)
      .generate(consumerId(), { date: day }, eod);
  }

  return {
    move,
    place,
    cancelAndRefund,
    returnOne,
    surfaces,
    pdfOf,
    consumerId,
    userId,
  };
}
