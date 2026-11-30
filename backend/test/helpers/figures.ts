import { PrismaClient } from '@prisma/client';
import { Boot, World, saleDto } from './domain';
import { createCustomer, createRewardsSettings } from '../factories';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { DashboardService } from '../../src/consumer/dashboard/services/dashboard.service';
import { CustomerService } from '../../src/consumer/customer/services/customer.service';
import { PaymentsService } from '../../src/consumer/payments/services/payments.service';
import { at, iso } from '../integration/reports/scenario';

/**
 * What a shop reads about its sales, from every screen that counts them, for one business day. Used to pin how an
 * order is counted (and that existing kinds of sale are counted exactly as before).
 */
export async function figures(
  db: PrismaClient,
  boot: Boot,
  consumerId: number,
  customerId: number,
  variantId: number,
  day: string,
) {
  const sales = boot.get(SalesService);
  return at(iso('12:00', day), async () => {
    const eod = (await sales.getEODReport(consumerId, { date: day })).summary;
    const dashboard = (
      await boot.get(DashboardService).getAnalytics(consumerId, {})
    ).summary;
    const stats = await sales.getSalesStats(consumerId);
    const customer = (
      await boot.get(CustomerService).getSummary(customerId, consumerId)
    ).sales;
    const partial = await boot
      .get(PaymentsService)
      .getPartiallyPaidSales({}, consumerId);
    const users = await sales.getUsersSalesStats(consumerId, day, day);
    const variants = await sales.getVariantSalesStats(consumerId, day, day);
    const variant = variants.data.find((row) => row.variant_id === variantId);
    const detail = await sales.getVariantSalesDetail(
      consumerId,
      variantId,
      day,
      day,
    );
    const target = await sales.getDailyTargetReport(consumerId, { date: day });
    const orders = await sales.getOnlineOrderStats(consumerId);
    const list = await sales.findAll({}, consumerId);
    const points = await db.customerRewardsPoints.findUnique({
      where: { customer_id: customerId },
    });
    return {
      eod_count: eod.total_sales,
      eod_amount: eod.total_amount,
      eod_net: eod.net_sale_amount,
      eod_due: eod.total_due,
      eod_online: eod.online_sales_amount,
      dash_count: dashboard.today_transactions,
      dash_total: dashboard.today_total_sale,
      dash_due: dashboard.today_due,
      dash_net: dashboard.today_net_sale,
      stats_count: stats.today_sales,
      stats_net: stats.today_net_amount,
      customer_count: customer.count,
      customer_due: customer.outstanding_amount,
      partial_due_sales: partial.meta.total,
      staff_net: users.reduce((sum, u) => sum + u.netSales, 0),
      variant_qty: variant?.total_qty ?? 0,
      variant_net: variant?.net_amount ?? 0,
      detail_net: detail.summary.net_amount,
      target_sold: target.summary.total_sold,
      online_today: orders.today.net_total,
      list_total: list.summary.total_amount,
      list_due: list.summary.total_due,
      points: points?.total_points ?? 0,
    };
  });
}

/** A customer, a priced variant with stock and a daily target, and rewards on (1 point per taka) */
export async function figuresShop(db: PrismaClient, w: World) {
  const consumerId = w.tenant.consumer.id;
  await createRewardsSettings(db, {
    consumer_id: consumerId,
    points_per_currency: 1,
  });
  const customer = await createCustomer(db, { consumer_id: consumerId });
  const variant = await w.stock({
    price: 100,
    batches: [{ qty: 100, cost: 40 }],
  });
  await db.productVariant.update({
    where: { id: variant.id },
    data: { daily_sale_objective: 50 },
  });
  return { customer, variant };
}

/** Creates a sale at `time` of `day` through the service and pins the database-stamped times to that instant */
export async function sellAt(
  db: PrismaClient,
  boot: Boot,
  w: World,
  lines: Parameters<typeof saleDto>[1],
  extra: object,
  pay: number | null | 'full',
  day: string,
  time = '09:00',
) {
  const instant = new Date(iso(time, day));
  const sale = (await at(instant.toISOString(), () =>
    boot.get(SalesService).create(
      saleDto(
        w.tenant,
        lines,
        {
          served_by_id: w.tenant.adminUser.id,
          ...extra,
        } as any,
        pay,
      ),
      w.tenant.consumer.id,
      w.tenant.adminUser.id,
    ),
  )) as { id: number };
  await db.$executeRaw`UPDATE sales SET sale_date = ${instant}, created_at = ${instant} WHERE id = ${sale.id}`;
  await db.$executeRaw`UPDATE sale_payments SET created_at = ${instant} WHERE sale_id = ${sale.id}`;
  return sale;
}
