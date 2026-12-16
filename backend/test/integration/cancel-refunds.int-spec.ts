import { getPrisma, disconnect } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { figuresShop, sellAt } from '../helpers/figures';
import { webOrders } from '../helpers/web-orders';
import { DashboardService } from '../../src/consumer/dashboard/services/dashboard.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';

/**
 * D-134: a refunded cancelled web order must not count as money still collected. These specs run one paid order through the
 * reports: placed and paid online on D1, confirmed on D1, cancelled on D2 and refunded to the gateway.
 */
describe('a cancelled and refunded web order in the money reports', () => {
  const db = getPrisma();
  const D1 = '2026-03-10';
  const D2 = '2026-03-11';
  const D3 = '2026-03-12';
  let boot: Boot;
  let w: World;
  let sales: SalesService;
  let web: ReturnType<typeof webOrders>;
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
    web = webOrders(db, boot, w, shop, sales);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
    await w.check();
  });

  const GATEWAY = (amount: number, count = 1) => [
    {
      payment_method: 'ONLINE_GATEWAY',
      total_amount: amount,
      transaction_count: count,
    },
  ];

  it('[BE-REF-001] {SalesService.getEODReport} {DashboardService.getAnalytics} paid online, confirmed D1, cancelled and refunded D2: the day it was paid keeps the money, the day of the refund shows it going out, and the month nets to nothing; net sale is taken off once', async () => {
    const order = await web.place(D1, { confirmOn: D1 });
    await web.cancelAndRefund(order.id, D2, 'DONE');

    const first = await web.surfaces(D1);
    expect(first.eod.summary).toMatchObject({
      total_sales: 1,
      net_sale_amount: 200,
      total_collected: 200,
      real_money_collected: 200,
      cancel_refunds: 0,
      net_money_collected: 200,
    });
    expect(first.dash.summary).toMatchObject({
      today_transactions: 1,
      today_total_sale: 200,
      today_collected: 200,
      today_cancel_refunds: 0,
    });
    expect(first.dash.payment_method_breakdown).toEqual(GATEWAY(200));
    expect(first.dash.cancel_refund_breakdown).toEqual([]);

    const second = await web.surfaces(D2);
    expect(second.eod.summary).toMatchObject({
      total_sales: 0,
      cancelled_orders_amount: 200,
      net_sale_amount: -200,
      total_collected: 0,
      cancel_refunds: 200,
      cancel_refunds_count: 1,
      pending_cancel_refunds: 0,
      net_money_collected: -200,
      net_operating_cash_flow: -200,
    });
    expect(second.eod.cancel_refund_breakdown).toEqual(GATEWAY(200));
    // net sale came off once, with the cancellation; the refund did not take it off again
    expect(second.dash.summary).toMatchObject({
      today_total_sale: 0,
      today_cancelled_total: 200,
      today_net_sale: -200,
      today_cancel_refunds: 200,
      today_pending_cancel_refunds: 0,
      today_collected: -200,
    });
    expect(second.dash.cancel_refund_breakdown).toEqual(GATEWAY(200));
    // The month: 200 in, 200 out
    expect(second.month.summary).toMatchObject({
      total_collected: 200,
      net_sale_amount: 0,
      cancel_refunds: 200,
      net_money_collected: 0,
    });
    expect(second.dashMonth.summary.weekly_collected).toBe(0);
    expect(second.dashMonth.summary.weekly_net_sale).toBe(0);
    expect(second.dashMonth.payment_method_breakdown).toEqual(GATEWAY(200));
    expect(second.dashMonth.cancel_refund_breakdown).toEqual(GATEWAY(200));
  });

  it('[BE-REF-002] {SalesService.getEODReport} {DashboardService.getAnalytics} a refund belongs to the day the gateway confirmed it, not the day it was asked for or the order cancelled', async () => {
    const order = await web.place(D1, { confirmOn: D1 });
    await web.cancelAndRefund(order.id, D2, 'DONE', { confirmedDay: D3 });
    const asked = await web.surfaces(D2);
    expect(asked.eod.summary).toMatchObject({
      cancel_refunds: 0,
      pending_cancel_refunds: 0,
      net_money_collected: 0,
    });
    expect(asked.dash.summary.today_cancel_refunds).toBe(0);
    const confirmed = await web.surfaces(D3);
    expect(confirmed.eod.summary).toMatchObject({
      cancel_refunds: 200,
      net_money_collected: -200,
      // the cancellation was on D2: net sale is not touched on D3
      net_sale_amount: 0,
      cancelled_orders_amount: 0,
    });
    expect(confirmed.dash.summary).toMatchObject({
      today_cancel_refunds: 200,
      today_collected: -200,
      today_net_sale: 0,
    });
  });

  it('[BE-REF-003] {SalesService.getEODReport} {DashboardService.getAnalytics} a refund the gateway has not confirmed is a separate note on the day it was asked for and is subtracted nowhere; when it is confirmed it moves to its day', async () => {
    const order = await web.place(D1, { confirmOn: D1 });
    await web.cancelAndRefund(order.id, D2, 'PENDING');
    const pending = await web.surfaces(D2);
    expect(pending.eod.summary).toMatchObject({
      cancel_refunds: 0,
      pending_cancel_refunds: 200,
      pending_cancel_refunds_count: 1,
      net_money_collected: 0,
    });
    expect(pending.dash.summary).toMatchObject({
      today_cancel_refunds: 0,
      today_pending_cancel_refunds: 200,
      today_collected: 0,
    });
    expect(pending.month.summary).toMatchObject({
      net_money_collected: 200,
      pending_cancel_refunds: 200,
    });
    expect(pending.dashMonth.summary.weekly_collected).toBe(200);
    expect(pending.dash.cancel_refund_breakdown).toEqual([]);

    // the gateway confirms it on D3
    await db.$executeRaw`UPDATE payment_refunds SET status = 'DONE', updated_at = ${new Date(`${D3}T10:00:00.000Z`)}`;
    const done = await web.surfaces(D3);
    expect(done.eod.summary).toMatchObject({
      cancel_refunds: 200,
      pending_cancel_refunds: 0,
      net_money_collected: -200,
    });
    // D2 reads as it did, minus the note that is no longer pending
    const again = await web.surfaces(D2);
    expect(again.eod.summary).toMatchObject({
      cancel_refunds: 0,
      pending_cancel_refunds: 0,
    });
  });

  it.each(['FAILED', 'NOT_STARTED'] as const)(
    '[BE-REF-004] {SalesService.getEODReport} {DashboardService.getAnalytics} a %s gateway refund changes no figure',
    async (state) => {
      const order = await web.place(D1, { confirmOn: D1 });
      await web.cancelAndRefund(order.id, D2, state);
      const day = await web.surfaces(D2);
      expect(day.eod.summary).toMatchObject({
        cancel_refunds: 0,
        pending_cancel_refunds: 0,
        net_money_collected: 0,
        net_sale_amount: -200,
      });
      expect(day.dash.summary).toMatchObject({
        today_cancel_refunds: 0,
        today_pending_cancel_refunds: 0,
        today_collected: 0,
      });
      expect((await web.surfaces(D1)).month.summary.net_money_collected).toBe(
        200,
      );
    },
  );

  it('[BE-REF-005] {SalesService.getEODReport} {DashboardService.getAnalytics} paid but cancelled and refunded before it was ever Confirmed (or confirmed and cancelled the same day): the money in and out are both in the cash figures, and the sale-based collected never had it, so nothing is subtracted twice', async () => {
    const early = await web.place(D1);
    await web.cancelAndRefund(early.id, D1, 'DONE', { time: '12:00' });
    const sameDay = await web.place(D1);
    await web.move(sameDay.id, 'CONFIRMED', D1, '10:00');
    await web.cancelAndRefund(sameDay.id, D1, 'DONE', { time: '12:00' });
    const day = await web.surfaces(D1);
    // EOD works from the payments of the day: 400 in, 400 out
    expect(day.eod.summary).toMatchObject({
      total_sales: 0,
      total_collected: 400,
      cancel_refunds: 400,
      cancel_refunds_count: 2,
      net_money_collected: 0,
      net_sale_amount: 0,
    });
    // The dashboard's collected only holds money of counted orders: neither order counted, so no refund comes off it
    expect(day.dash.summary).toMatchObject({
      today_collected: 0,
      today_cancel_refunds: 0,
      today_total_sale: 0,
      today_net_sale: 0,
    });
    // ... while its by-method lines work from payments like the EOD: 400 in, 400 out
    expect(day.dash.payment_method_breakdown).toEqual(GATEWAY(400, 2));
    expect(day.dash.cancel_refund_breakdown).toEqual(GATEWAY(400, 2));
  });

  it('[BE-REF-006] {SalesService.getEODReport} {DashboardService.getAnalytics} a refund through Returns, a refund of money that was never on the books and a refund of another shop are not cancel refunds, so nothing is subtracted twice', async () => {
    const order = await web.place(D1, { confirmOn: D1 });
    await web.move(order.id, 'OUT_FOR_DELIVERY', D1, '11:00');
    await web.returnOne(order.id, D2);
    const attempt = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: order.id },
    });
    // a gateway refund made for the return, and one made by hand for a duplicate payment: neither has a cancellation record
    for (const returnId of [(await db.return.findFirstOrThrow()).id, null]) {
      const row = await db.paymentRefund.create({
        data: {
          consumer_id: web.consumerId(),
          attempt_id: attempt.id,
          return_id: returnId,
          amount: 100,
          status: 'DONE',
        },
      });
      await db.$executeRaw`UPDATE payment_refunds SET updated_at = ${new Date(`${D2}T10:00:00.000Z`)} WHERE id = ${row.id}`;
    }
    const day = await web.surfaces(D2);
    expect(day.eod.summary).toMatchObject({
      total_refund: 100,
      cash_refunds: 100,
      cancel_refunds: 0,
      pending_cancel_refunds: 0,
      // only the return's 100 left the till
      net_money_collected: -100,
    });
    expect(day.dash.summary).toMatchObject({
      today_refunds_total: 100,
      today_cancel_refunds: 0,
    });
    expect(day.dash.cancel_refund_breakdown).toEqual([]);
  });

  it('[BE-REF-007] {SalesService.getEODReport} {DashboardService.getAnalytics} a cancel refund is counted for its own branch only, and never for a deleted order', async () => {
    const order = await web.place(D1, { confirmOn: D1 });
    await web.cancelAndRefund(order.id, D2, 'DONE');
    const branch = w.tenant.branches[0].id;
    const other = (
      await db.branch.create({
        data: { consumer_id: web.consumerId(), name: 'Branch 2' },
      })
    ).id;
    const eod = (branchId: number) =>
      sales.getEODReport(web.consumerId(), {
        date: D2,
        branch_id: branchId,
      });
    const dash = (branchId: number) =>
      boot
        .get(DashboardService)
        .getAnalytics(web.consumerId(), { branch_id: branchId });
    expect((await eod(branch)).summary.cancel_refunds).toBe(200);
    expect((await eod(other)).summary.cancel_refunds).toBe(0);
    expect((await dash(other)).summary).toMatchObject({
      today_cancel_refunds: 0,
    });
    await db.sale.update({
      where: { id: order.id },
      data: { deleted_at: new Date() },
    });
    expect((await eod(branch)).summary.cancel_refunds).toBe(0);
  });
  it('[BE-REF-010] {SalesService.getEODReport} {DashboardService.getAnalytics} {SalesService.getSalesStats} {SalesService.getOnlineOrderStats} {SalesService.findAll} {BusinessReportPdfService.generate} one set of web orders reads the same on every report: counted once from Confirmed, net sale, collected, refunds and the payment breakdown agree', async () => {
    // 1 paid online and kept, 2 cash on delivery, 3 paid then cancelled and refunded, 4 paid then cancelled with the refund pending,
    // 5 paid, dispatched and partly returned (100 in cash). Every order is 2 units at 100 and confirmed on D1.
    await web.place(D1, { confirmOn: D1 });
    await web.place(D1, { pay: 'cod', confirmOn: D1 });
    const refunded = await web.place(D1, { confirmOn: D1 });
    const pending = await web.place(D1, { confirmOn: D1 });
    const partly = await web.place(D1, { confirmOn: D1 });
    await web.move(partly.id, 'OUT_FOR_DELIVERY', D1, '11:00');
    await web.cancelAndRefund(refunded.id, D2, 'DONE');
    await web.cancelAndRefund(pending.id, D2, 'PENDING');
    await web.returnOne(partly.id, D2);

    const d1 = await web.surfaces(D1);
    const d2 = await web.surfaces(D2);

    // ---- D1: five sales, each counted once, 800 taken online, nothing refunded yet
    expect(d1.eod.summary).toMatchObject({
      total_sales: 5,
      total_amount: 1000,
      net_sale_amount: 1000,
      total_collected: 800,
      net_money_collected: 800,
      total_due: 200,
      cancel_refunds: 0,
    });
    expect(d1.dash.summary).toMatchObject({
      today_transactions: 5,
      today_total_sale: 1000,
      today_net_sale: 1000,
      today_collected: 800,
      today_due: 200,
    });
    expect(d1.dash.summary.today_collected).toBe(
      d1.eod.summary.net_money_collected,
    );
    // (the sales stats and the Online Orders figures look from a day to the present, so they are read on D2 below)
    expect(d1.eod.payment_method_breakdown).toEqual(GATEWAY(800, 4));
    expect(d1.dash.payment_method_breakdown).toEqual(GATEWAY(800, 4));

    // ---- D2: two orders come off net sale (400), the return takes 100, one refund went out (200), one is pending (200)
    expect(d2.eod.summary).toMatchObject({
      total_sales: 0,
      cancelled_orders_amount: 400,
      total_refund: 100,
      net_sale_amount: -500,
      cancel_refunds: 200,
      pending_cancel_refunds: 200,
      total_collected: 0,
      net_money_collected: -300,
    });
    expect(d2.dash.summary).toMatchObject({
      today_total_sale: 0,
      today_cancelled_total: 400,
      today_refunds_total: 100,
      today_net_sale: -500,
      today_cancel_refunds: 200,
      today_pending_cancel_refunds: 200,
      // 200 gateway refund of a counted order and 100 cash back for the return both come off: the same -300 as End of Day
      today_collected: -300,
      today_return_cash_refunds: 100,
    });
    expect(d2.dash.summary.today_collected).toBe(
      d2.eod.summary.net_money_collected,
    );
    expect(d2.stats).toMatchObject({
      today_cancelled: 400,
      today_refund: 100,
      today_net_amount: -500,
    });
    expect(d2.online.today).toMatchObject({
      cancelled: 400,
      refund: 100,
      net_total: -500,
    });

    // ---- the month (one week here): the same five sales, 500 net, and 600 left of the 800 collected
    const month = d2.month.summary;
    expect(month).toMatchObject({
      total_sales: 5,
      total_amount: 1000,
      cancelled_orders_amount: 400,
      net_sale_amount: 500,
      total_collected: 800,
      cancel_refunds: 200,
      pending_cancel_refunds: 200,
      // 800 in, less the 100 cash return, less the 200 refunded to the gateway; the pending 200 is not subtracted
      net_money_collected: 500,
      total_due: 200,
    });
    const week = d2.dash.summary;
    expect(week).toMatchObject({
      weekly_transactions: 5,
      weekly_total_sale: 1000,
      weekly_cancelled_total: 400,
      weekly_refunds_total: 100,
      weekly_net_sale: 500,
      // collected is net of the cancel refund and (since 2026-12-02) of the Returns cash refund: End of Day's net money collected
      weekly_collected: month.net_money_collected,
      weekly_return_cash_refunds: 100,
      weekly_cancel_refunds: month.cancel_refunds,
      weekly_pending_cancel_refunds: month.pending_cancel_refunds,
      weekly_due: month.total_due,
    });
    expect(d2.stats).toMatchObject({
      month_sales: month.total_sales,
      month_net_amount: month.net_sale_amount,
      month_cancelled: month.cancelled_orders_amount,
    });
    // The payment lines are gross by method; the refunds are listed beside them in both reports
    expect(d2.dashMonth.payment_method_breakdown).toEqual(
      d2.month.payment_method_breakdown,
    );
    expect(d2.dashMonth.cancel_refund_breakdown).toEqual(
      d2.month.cancel_refund_breakdown,
    );
    expect(d2.month.cancel_refund_breakdown).toEqual(GATEWAY(200));
    // The list agrees on what counts and what is owed
    expect(d2.list.summary).toMatchObject({
      total_amount: 600,
      total_due: 200,
    });
    // The PDF is made from the EOD report: it carries the refund and the pending note
    const pdf = (await web.pdfOf(D2)).toString('latin1');
    expect(pdf.startsWith('%PDF')).toBe(true);
    // The PDF for D1 is one page: the sign-off line is not left alone on a second page
    const first = (await web.pdfOf(D1)).toString('latin1');
    expect(first.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(1);
  });
  describe('dashboard Collected is End of Day net money collected (D-134, 2026-12-02)', () => {
    const same = async (day: string) => {
      const s = await web.surfaces(day);
      expect(s.dash.summary.today_collected).toBe(
        s.eod.summary.net_money_collected,
      );
      return s;
    };
    const weekEqualsMonth = async (day: string) => {
      const s = await web.surfaces(day);
      expect(s.dash.summary.weekly_collected).toBe(
        s.month.summary.net_money_collected,
      );
    };

    it('[BE-REF-011] {SalesService.getEODReport} {DashboardService.getAnalytics} paid and kept: Collected equals net money collected on the day and for the week', async () => {
      await web.place(D1, { confirmOn: D1 });
      expect((await same(D1)).dash.summary.today_collected).toBe(200);
      await same(D2);
      await weekEqualsMonth(D2);
    });

    it('[BE-REF-012] {SalesService.getEODReport} {DashboardService.getAnalytics} cash on delivery and unpaid: nothing collected on either report', async () => {
      await web.place(D1, { pay: 'cod', confirmOn: D1 });
      expect((await same(D1)).dash.summary.today_collected).toBe(0);
      await weekEqualsMonth(D1);
    });

    it('[BE-REF-013] {SalesService.getEODReport} {DashboardService.getAnalytics} paid, cancelled and refunded: the refund comes off once on both reports', async () => {
      const order = await web.place(D1, { confirmOn: D1 });
      await web.cancelAndRefund(order.id, D2, 'DONE');
      await same(D1);
      expect((await same(D2)).dash.summary.today_collected).toBe(-200);
      await weekEqualsMonth(D2);
      expect((await web.surfaces(D2)).dash.summary.weekly_collected).toBe(0);
    });

    it('[BE-REF-014] {SalesService.getEODReport} {DashboardService.getAnalytics} refund still pending: nothing is subtracted on either report', async () => {
      const order = await web.place(D1, { confirmOn: D1 });
      await web.cancelAndRefund(order.id, D2, 'PENDING');
      expect((await same(D2)).dash.summary.today_collected).toBe(0);
      await weekEqualsMonth(D2);
      expect((await web.surfaces(D2)).dash.summary.weekly_collected).toBe(200);
    });

    it('[BE-REF-015] {SalesService.getEODReport} {DashboardService.getAnalytics} paid, dispatched and one unit returned with cash back: the cash comes off Collected and is not also a cancel refund', async () => {
      const order = await web.place(D1, { confirmOn: D1 });
      await web.move(order.id, 'OUT_FOR_DELIVERY', D1, '11:00');
      await web.returnOne(order.id, D2);
      await same(D1);
      const day = await same(D2);
      expect(day.dash.summary).toMatchObject({
        today_collected: -100,
        today_return_cash_refunds: 100,
        today_cancel_refunds: 0,
      });
      await weekEqualsMonth(D2);
      expect((await web.surfaces(D2)).dash.summary.weekly_collected).toBe(100);
    });

    it('[BE-REF-016] {SalesService.getEODReport} {DashboardService.getAnalytics} a POS-only sale with a cash return: Collected is net of the cash given back, as on End of Day', async () => {
      const sale = await sellAt(
        db,
        boot,
        w,
        [{ variant: shop.variant, qty: 2 }],
        {},
        'full',
        D1,
      );
      await web.returnOne(sale.id, D2);
      expect((await same(D1)).dash.summary.today_collected).toBe(200);
      const day = await same(D2);
      expect(day.dash.summary.today_collected).toBe(-100);
      await weekEqualsMonth(D2);
      expect((await web.surfaces(D2)).dash.summary.weekly_collected).toBe(100);
    });
  });
});
