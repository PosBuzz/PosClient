import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { getPrisma, disconnect } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { figures, figuresShop, sellAt } from '../helpers/figures';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { PaymentsService } from '../../src/consumer/payments/services/payments.service';
import { RewardsService } from '../../src/consumer/rewards/services/rewards.service';
import { OnlineOrderStockService } from '../../src/consumer/sales/online-order-stock.service';
import { PaymentMethod } from '../../src/consumer/sales/dto/create-sale.dto';
import { at, iso } from './reports/scenario';

/**
 * PLAN 27.10 decision 1, C7, C8 and 27.11 (D-091): an online order of the Online Store counts as a sale (reports,
 * dashboard, what the customer owes, reward points) only from Confirmed. Cancelling it later takes it off the day of
 * the cancellation, so days already reported never change. The shop's first branch is its Online branch.
 */
describe('online orders count from Confirmed', () => {
  const db = getPrisma();
  const D1 = '2026-03-10';
  const D2 = '2026-03-11';
  const D3 = '2026-03-12';
  const D4 = '2026-03-13';
  let boot: Boot;
  let w: World;
  let sales: SalesService;
  let shop: Awaited<ReturnType<typeof figuresShop>>;

  beforeAll(async () => {
    boot = await bootDomain();
    sales = boot.get(SalesService);
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
    await db.branch.update({
      where: { id: w.tenant.branches[0].id },
      data: { is_online: true },
    });
    shop = await figuresShop(db, w);
  });
  afterEach(() => w.check());

  const consumerId = () => w.tenant.consumer.id;
  const userId = () => w.tenant.adminUser.id;
  /** Two units at 100 for the shop's customer, ordered at 09:00 of `day` */
  const order = (
    pay: number | null | 'full' = 100,
    day = D1,
    extra: object = {},
  ) =>
    sellAt(
      db,
      boot,
      w,
      [{ variant: shop.variant, qty: 2 }],
      { customer_id: shop.customer.id, is_online_order: true, ...extra },
      pay,
      day,
    );
  const move = (id: number, status: string, day: string, time = '10:00') =>
    at(iso(time, day), () =>
      sales.updateOnlineOrderStatus(
        id,
        { status } as any,
        consumerId(),
        userId(),
      ),
    );
  const read = (day: string) =>
    figures(db, boot, consumerId(), shop.customer.id, shop.variant.id, day);
  const eod = (day: string, period: 'day' | 'month' = 'day') =>
    at(iso('18:00', day), () =>
      sales.getEODReport(consumerId(), { date: day, period } as any),
    );
  /** The figures of a past day that are bounded to that day: they must never change once the day is over */
  const closed = async (day: string) => {
    const report = await eod(day);
    const staff = await sales.getUsersSalesStats(consumerId(), day, day);
    const variants = await sales.getVariantSalesStats(consumerId(), day, day);
    const target = await sales.getDailyTargetReport(consumerId(), {
      date: day,
    });
    return {
      summary: report.summary,
      products: report.product_sales,
      hours: report.hourly_sales,
      statuses: report.payment_status_breakdown,
      staff,
      variants: variants.data,
      target: target.summary,
    };
  };
  const points = async () =>
    (
      await db.customerRewardsPoints.findUnique({
        where: { customer_id: shop.customer.id },
      })
    )?.total_points ?? 0;
  const spells = (id: number) =>
    db.saleRevenuePeriod.findMany({
      where: { sale_id: id },
      orderBy: { id: 'asc' },
      select: { confirmed_at: true, reversed_at: true },
    });
  const announced = (id: number) =>
    db.outboxEvent.count({ where: { idempotency_key: `sale.created:${id}` } });

  const NOTHING = {
    eod_count: 0,
    eod_amount: 0,
    eod_net: 0,
    eod_due: 0,
    eod_online: 0,
    dash_count: 0,
    dash_total: 0,
    dash_due: 0,
    dash_net: 0,
    stats_count: 0,
    stats_net: 0,
    customer_count: 0,
    customer_due: 0,
    partial_due_sales: 0,
    staff_net: 0,
    variant_qty: 0,
    variant_net: 0,
    detail_net: 0,
    target_sold: 0,
    online_today: 0,
    list_total: 0,
    list_due: 0,
    points: 0,
  };
  const COUNTED = {
    eod_count: 1,
    eod_amount: 200,
    eod_net: 200,
    eod_due: 100,
    eod_online: 200,
    dash_count: 1,
    dash_total: 200,
    dash_due: 100,
    dash_net: 200,
    stats_count: 1,
    stats_net: 200,
    customer_count: 1,
    customer_due: 100,
    partial_due_sales: 1,
    staff_net: 200,
    variant_qty: 2,
    variant_net: 200,
    detail_net: 200,
    target_sold: 2,
    online_today: 200,
    list_total: 200,
    list_due: 100,
    points: 0,
  };

  it('[BE-REV-010] {SalesService.create} {SalesService.getEODReport} a Pending order counts nowhere: no sale, due, points or invoice event; its money is shown as taken for an uncounted order', async () => {
    const sale = await order(100);
    expect(await read(D1)).toEqual(NOTHING);
    expect(await spells(sale.id)).toEqual([]);
    expect(await announced(sale.id)).toBe(0);
    const { summary } = await eod(D1);
    expect(summary).toMatchObject({
      advance_collected: 100,
      due_collected: 0,
      period_sales_collected: 0,
      total_collected: 100,
    });
    // it is still listed, and cancelling it before confirmation never counts
    expect((await sales.findAll({} as any, consumerId())).data).toHaveLength(1);
    await move(sale.id, 'CANCELLED', D2);
    expect(await read(D2)).toEqual(NOTHING);
    expect(await spells(sale.id)).toEqual([]);
  });

  it('[BE-REV-011] {SalesService.updateOnlineOrderStatus} {SalesService.getEODReport} {SalesService.getSalesStats} {SalesService.getVariantSalesStats} {SalesService.getDailyTargetReport} {SalesService.getUsersSalesStats} Confirmed counts the order on the day of confirmation, everywhere, and later statuses change nothing', async () => {
    const sale = await order(100);
    const before = await closed(D1);
    await move(sale.id, 'CONFIRMED', D2);
    expect(await read(D2)).toEqual(COUNTED);
    expect(await closed(D1)).toEqual(before);
    expect(await announced(sale.id)).toBe(1);
    const report = await eod(D2);
    expect(report.summary).toMatchObject({
      advance_collected: 0,
      // the money was taken the day before
      total_collected: 0,
      cancelled_orders_count: 0,
    });
    expect(
      report.hourly_sales[new Date(iso('10:00', D2)).getHours()],
    ).toMatchObject({ sales_count: 1 });
    for (const status of [
      'PROCESSING',
      'READY',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]) {
      await move(sale.id, status, D3);
    }
    expect(await spells(sale.id)).toEqual([
      { confirmed_at: new Date(iso('10:00', D2)), reversed_at: null },
    ]);
    expect(await announced(sale.id)).toBe(1);
    expect((await eod(D3)).summary.total_sales).toBe(0);
  });

  it('[BE-REV-012] {SalesService.updateOnlineOrderStatus} {SalesService.getEODReport} {SalesService.getUserSalesDetail} cancelling a confirmed order takes it off on the day of the cancellation; the day it counted does not change', async () => {
    const sale = await order(100);
    await move(sale.id, 'CONFIRMED', D2);
    const reported = await closed(D2);
    await move(sale.id, 'CANCELLED', D3);

    expect(await closed(D2)).toEqual(reported);
    expect(await read(D3)).toEqual({
      ...NOTHING,
      eod_net: -200,
      dash_net: -200,
      stats_net: -200,
      staff_net: -200,
      variant_net: -200,
      online_today: -200,
    });
    const report = await eod(D3);
    expect(report.summary).toMatchObject({
      cancelled_orders_count: 1,
      cancelled_orders_amount: 200,
      net_operating_result: -200,
      total_returns: 0,
    });
    expect(report.product_sales).toEqual([
      expect.objectContaining({
        quantity_sold: 0,
        quantity_cancelled: 2,
        cancelled_amount: 200,
        net_amount: -200,
      }),
    ]);
    // The whole month adds up to nothing
    const month = (await eod(D3, 'month')).summary;
    expect(month).toMatchObject({
      total_sales: 1,
      cancelled_orders_count: 1,
      net_sale_amount: 0,
      total_due: 0,
    });
    const detail: any = await sales.getUserSalesDetail(
      consumerId(),
      userId(),
      D2,
      D3,
    );
    expect(detail.meta).toMatchObject({
      total_amount: 200,
      total_cancelled: 200,
      net_amount: 0,
    });
    expect(detail.data).toEqual([
      expect.objectContaining({ cancelled: true, net_amount: 0 }),
    ]);
    const lines: any = await sales.getVariantSalesDetail(
      consumerId(),
      shop.variant.id,
      D2,
      D2,
    );
    expect(lines.summary).toMatchObject({ total_qty: 2, returned_qty: 2 });
  });

  it.each(['PENDING', 'RETURNED'])(
    '[BE-REV-013] {SalesService.updateOnlineOrderStatus} moving a confirmed order to %s takes it off like a cancellation',
    async (back) => {
      const sale = await order('full');
      expect(await points()).toBe(0);
      await move(sale.id, 'CONFIRMED', D2);
      expect(await points()).toBe(200);
      await move(sale.id, back, D3);
      expect((await eod(D3)).summary.cancelled_orders_amount).toBe(200);
      expect(await points()).toBe(0);
      expect(await spells(sale.id)).toEqual([
        {
          confirmed_at: new Date(iso('10:00', D2)),
          reversed_at: new Date(iso('10:00', D3)),
        },
      ]);
    },
  );

  it('[BE-REV-014] {SalesService.updateOnlineOrderStatus} confirming and undoing on one business day leaves no trace, and confirming again counts once', async () => {
    const sale = await order('full');
    await move(sale.id, 'CONFIRMED', D2, '09:00');
    await move(sale.id, 'PENDING', D2, '09:30');
    expect(await spells(sale.id)).toEqual([]);
    expect(await points()).toBe(0);
    expect((await eod(D2)).summary).toMatchObject({
      total_sales: 0,
      cancelled_orders_count: 0,
    });
    await move(sale.id, 'CONFIRMED', D2, '10:00');
    expect(await points()).toBe(200);
    expect(await announced(sale.id)).toBe(1);
    expect(await spells(sale.id)).toHaveLength(1);

    // cancelled and taken up again the same later day: the cancellation is undone
    await move(sale.id, 'CANCELLED', D3, '09:00');
    await move(sale.id, 'CONFIRMED', D3, '09:30');
    expect(await spells(sale.id)).toEqual([
      { confirmed_at: new Date(iso('10:00', D2)), reversed_at: null },
    ]);
    expect((await eod(D3)).summary).toMatchObject({
      total_sales: 0,
      cancelled_orders_count: 0,
    });
    expect(await points()).toBe(200);
  });

  it('[BE-REV-015] {SalesService.updateOnlineOrderStatus} an order confirmed again on a later day counts again there, with its points back once and no second invoice', async () => {
    const sale = await order('full');
    await move(sale.id, 'CONFIRMED', D1);
    await move(sale.id, 'CANCELLED', D2);
    const first = await closed(D1);
    const second = await closed(D2);
    await move(sale.id, 'CONFIRMED', D3);
    expect(await closed(D1)).toEqual(first);
    expect(await closed(D2)).toEqual(second);
    expect((await eod(D3)).summary).toMatchObject({
      total_sales: 1,
      total_amount: 200,
    });
    expect((await eod(D3, 'month')).summary).toMatchObject({
      total_sales: 2,
      cancelled_orders_count: 1,
      net_sale_amount: 200,
    });
    expect(await points()).toBe(200);
    expect(await announced(sale.id)).toBe(1);
    await move(sale.id, 'CANCELLED', D4);
    expect(await points()).toBe(0);
    expect((await eod(D3, 'month')).summary.net_sale_amount).toBe(0);
    const ledger = await db.customerRewardsPoints.findUniqueOrThrow({
      where: { customer_id: shop.customer.id },
    });
    expect(ledger.lifetime_earned).toBe(200);
  });

  it('[BE-REV-016] {SalesService.create} an order staff create already confirmed counts from its sale date, earns once and is announced', async () => {
    const sale = await order('full', D1, { online_order_status: 'CONFIRMED' });
    expect(await spells(sale.id)).toHaveLength(1);
    expect(await points()).toBe(200);
    expect(await announced(sale.id)).toBe(1);
    const cancelled = await order('full', D1, {
      online_order_status: 'CANCELLED',
    });
    expect(await spells(cancelled.id)).toEqual([]);
    expect(await announced(cancelled.id)).toBe(0);
    expect(await points()).toBe(200);
  });

  it('[BE-REV-017] {PaymentsService.getPartiallyPaidSales} {PaymentsService.makePayment} {PaymentsService.getSaleForPayment} an advance may be taken on a Pending order; none on a cancelled one; points count what was paid by confirmation', async () => {
    const payments = boot.get(PaymentsService);
    const sale = await order(null);
    await payments.makePayment(
      {
        sale_id: sale.id,
        payments: [{ payment_method: PaymentMethod.CASH, amount: 200 }],
      } as any,
      consumerId(),
    );
    expect(await points()).toBe(0);
    await move(sale.id, 'CONFIRMED', D2);
    expect(await points()).toBe(200);

    const other = await order(null);
    await move(other.id, 'CANCELLED', D2);
    const refused =
      'Cannot make payment on a cancelled or returned online order';
    await expect(
      payments.getSaleForPayment(other.id, consumerId()),
    ).rejects.toThrow(refused);
    await expect(
      payments.makePayment(
        {
          sale_id: other.id,
          payments: [{ payment_method: PaymentMethod.CASH, amount: 10 }],
        } as any,
        consumerId(),
      ),
    ).rejects.toThrow(refused);
    expect(
      (await payments.getPartiallyPaidSales({} as any, consumerId())).meta
        .total,
    ).toBe(0);
  });

  it('[BE-REV-018] {SalesService.updateOnlineOrderStatus} points the customer has already spent do not block a cancellation: only what is left is taken back', async () => {
    const sale = await order('full');
    await move(sale.id, 'CONFIRMED', D1);
    await boot.get(RewardsService).adjustPoints(
      consumerId(),
      {
        customer_id: shop.customer.id,
        points: -150,
        description: 'Spent',
      },
      userId(),
    );
    await move(sale.id, 'CANCELLED', D2);
    expect(await points()).toBe(0);
    // confirmed again, only what was taken back returns
    await move(sale.id, 'CONFIRMED', D3);
    expect(await points()).toBe(50);
  });

  it('[BE-REV-019] {OnlineOrderStockService.placeOnlineOrder} {OnlineOrderStockService.changeStatus} a web order counts and is announced when confirmed, and a rolled-back confirmation leaves nothing', async () => {
    const stock = boot.get(OnlineOrderStockService);
    const sale = await db.$transaction((tx) =>
      stock.placeOnlineOrder(tx, {
        consumerId: consumerId(),
        sale: {
          sale_number: 'W-1',
          subtotal: 100,
          total_amount: 100,
          payment_status: 'due',
          customer_id: shop.customer.id,
        },
        items: [
          {
            variant_id: shop.variant.id,
            quantity: 1,
            unit_price: 100,
            line_total: 100,
          },
        ],
      }),
    );
    expect(await spells(sale.id)).toEqual([]);
    expect(await announced(sale.id)).toBe(0);
    await expect(
      db.$transaction(async (tx) => {
        await stock.changeStatus(tx, consumerId(), sale.id, null, 'CONFIRMED');
        throw new Error('payment failed');
      }),
    ).rejects.toThrow('payment failed');
    expect(await spells(sale.id)).toEqual([]);
    expect(await announced(sale.id)).toBe(0);
    await db.$transaction((tx) =>
      stock.changeStatus(tx, consumerId(), sale.id, null, 'CONFIRMED'),
    );
    expect(await spells(sale.id)).toHaveLength(1);
    expect(await announced(sale.id)).toBe(1);
  });

  it('[BE-REV-020] {SalesService.softDelete} {SalesService.restore} deleting a confirmed order removes it from every figure, and restoring brings it back', async () => {
    const sale = await order(100);
    await move(sale.id, 'CONFIRMED', D1);
    const counted = await closed(D1);
    await sales.softDelete(sale.id, consumerId(), userId(), {});
    expect((await eod(D1)).summary.total_sales).toBe(0);
    await sales.restore(sale.id, consumerId(), userId());
    expect(await closed(D1)).toEqual(counted);
  });

  it('[BE-REV-022] {SalesService.getEODReport} confirmed an hour before the month ends and cancelled an hour later: the closed month keeps the sale, the next one takes it off, in the business time zone', async () => {
    // Local times, so the same wall-clock instants in whatever zone the suite runs
    const lateJanuary = new Date(2026, 0, 31, 23, 30);
    const earlyFebruary = new Date(2026, 1, 1, 0, 30);
    const sale = await order(100, '2026-01-20');
    const change = (status: string, when: Date) =>
      at(when.toISOString(), () =>
        sales.updateOnlineOrderStatus(
          sale.id,
          { status } as any,
          consumerId(),
          userId(),
        ),
      );
    const month = async (date: string) =>
      (
        await sales.getEODReport(consumerId(), {
          date,
          period: 'month',
        } as any)
      ).summary;
    await change('CONFIRMED', lateJanuary);
    const january = await month('2026-01-31');
    expect(january).toMatchObject({
      total_sales: 1,
      net_sale_amount: 200,
      total_due: 100,
    });
    await change('CANCELLED', earlyFebruary);
    expect(await month('2026-01-31')).toEqual(january);
    expect(await month('2026-02-01')).toMatchObject({
      total_sales: 0,
      cancelled_orders_count: 1,
      net_sale_amount: -200,
    });
  });

  it('[BE-REV-021] {SalesService.updateOnlineOrderStatus} whatever statuses follow each other over the days, past days never change and the days add up to what counts now', async () => {
    const statuses = [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'RETURNED',
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            status: fc.constantFrom(...statuses),
            nextDay: fc.boolean(),
          }),
          { minLength: 1, maxLength: 7 },
        ),
        async (steps) => {
          await db.sale.deleteMany({
            where: { consumer_id: consumerId(), is_online_order: true },
          });
          await db.inventoryAuditLog.deleteMany({
            where: {
              consumer_id: consumerId(),
              event_type: { not: 'PURCHASE_IN' },
            },
          });
          await db.inventoryBatch.updateMany({
            where: { variant_id: shop.variant.id },
            data: { quantity: 100, reserved_quantity: 0 },
          });
          const sale = await order(null);
          let day = 10;
          let hour = 10;
          const seen = new Map<string, number>();
          const dayOf = (n: number) => `2026-03-${n}`;
          const net = async (date: string) => {
            const { summary } = await eod(date);
            return summary.total_amount - summary.cancelled_orders_amount!;
          };
          for (const step of steps) {
            if (step.nextDay) {
              seen.set(dayOf(day), await net(dayOf(day)));
              day += 1;
              hour = 10;
            }
            await move(sale.id, step.status, dayOf(day), `${hour++}:00`);
            for (const [past, value] of seen) {
              expect(await net(past)).toBe(value);
            }
            expect(
              (await findViolations(db)).filter((v) => v.id === 'INV-22'),
            ).toEqual([]);
          }
          let total = 0;
          for (let n = 10; n <= day; n++) total += await net(dayOf(n));
          const now = steps.at(-1)!.status;
          const counts = !['PENDING', 'CANCELLED', 'RETURNED'].includes(now);
          expect(total).toBe(counts ? 200 : 0);
        },
      ),
      { numRuns: 20, seed: 91 },
    );
  });

  it('[BE-REV-023] {SalesService.getEODReport} an order confirmed twice in one month is two sales and one cancellation, but one parcel of its delivery partner', async () => {
    const partner = await db.deliveryPartner.create({
      data: { consumer_id: consumerId(), name: 'Courier' },
    });
    const sale = await order(null);
    await at(iso('10:00', D1), () =>
      sales.updateOnlineOrderStatus(
        sale.id,
        { status: 'CONFIRMED', delivery_partner_id: partner.id } as any,
        consumerId(),
        userId(),
      ),
    );
    await move(sale.id, 'CANCELLED', D2);
    await move(sale.id, 'DELIVERED', D3);
    const report = await eod(D3, 'month');
    expect(report.summary).toMatchObject({
      total_sales: 2,
      cancelled_orders_count: 1,
      online_sales_count: 2,
    });
    expect(report.delivery_partners).toEqual([
      expect.objectContaining({
        partner_id: partner.id,
        orders_delivered: 1,
        orders_on_the_way: 0,
      }),
    ]);
  });

  it('[BE-REV-030] {SalesService.getEODReport} the migration keeps the figures of orders that already existed: all counted from their sale date, whatever their status', async () => {
    // As the previous release left them: held orders in every state, with no confirmation recorded
    const ids: number[] = [];
    for (const status of ['PENDING', 'CONFIRMED', 'CANCELLED', 'DELIVERED']) {
      const sale = await order(100);
      if (status !== 'PENDING') await move(sale.id, status, D1);
      ids.push(sale.id);
    }
    await db.saleRevenuePeriod.deleteMany({});
    await db.sale.updateMany({
      where: { id: { in: ids } },
      data: { confirmed_at: null },
    });

    const sql = readFileSync(
      resolve(
        __dirname,
        '../../prisma/migrations/20261201160000_online_order_confirmed_sales/migration.sql',
      ),
      'utf8',
    );
    const backfill = sql
      .slice(sql.indexOf('UPDATE "sales" SET "confirmed_at"'))
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(backfill).toHaveLength(2);
    for (const statement of backfill) await db.$executeRawUnsafe(statement);

    const { summary } = await eod(D1);
    expect(summary).toMatchObject({
      total_sales: 4,
      total_amount: 800,
      total_due: 400,
      cancelled_orders_count: 0,
      net_sale_amount: 800,
    });
    // INV-22 describes orders placed after the migration; these backfilled rows are put right before the net runs
    await db.saleRevenuePeriod.deleteMany({
      where: { sale_id: { in: [ids[0], ids[2]] } },
    });
    await db.sale.updateMany({
      where: { id: { in: [ids[0], ids[2]] } },
      data: { confirmed_at: null },
    });
  });
});
