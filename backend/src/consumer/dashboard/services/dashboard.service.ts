import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  DashboardAnalyticsDto,
  DashboardAnalyticsResponse,
  SalesTrendPoint,
} from '../dto/dashboard-analytics.dto';
import { InventoryService } from '../../inventory/services/inventory.service';
import {
  businessTimeZone,
  toLocalDateString,
} from '../../../common/utils/business-time.util';
import { isClientError } from '../../../common/errors/client-error';

import {
  countedInPeriod,
  countedWhenSavedIn,
  orderMovement,
  orderTotals,
  totalsOf,
} from '../../sales/revenue-queries';
import { cancelRefundsIn, sumRefunds } from '../../sales/cancel-refunds';
import { asQty } from '../../../common/utils/quantity';
@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}

  async getAnalytics(
    consumerId: number,
    query: DashboardAnalyticsDto,
  ): Promise<DashboardAnalyticsResponse> {
    try {
      const now = new Date();

      // Day/week/month windows in business-local time (see business-time.util)
      const todayStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        0,
        0,
        0,
        0,
      );

      const todayEnd = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        23,
        59,
        59,
        999,
      );

      // Saturday–Friday week window.
      const weekStart = new Date(todayStart);
      const dayOfWeek = weekStart.getDay(); // 0=Sun … 6=Sat
      // Distance back to most-recent Saturday
      const saturdayOffset = dayOfWeek === 6 ? 0 : -(dayOfWeek + 1);
      weekStart.setDate(weekStart.getDate() + saturdayOffset);
      weekStart.setHours(0, 0, 0, 0);

      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      weekEnd.setHours(23, 59, 59, 999);

      // Monthly date range (1st of current month to end of current month)
      const monthStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        1,
        0,
        0,
        0,
        0,
      );
      const monthEnd = new Date(
        now.getFullYear(),
        now.getMonth() + 1,
        0,
        23,
        59,
        59,
        999,
      );

      // Helper function to get date range based on period
      const getDateRange = (period: 'daily' | 'weekly' | 'monthly') => {
        switch (period) {
          case 'daily':
            return { start: todayStart, end: todayEnd };
          case 'monthly':
            return { start: monthStart, end: monthEnd };
          case 'weekly':
          default:
            return { start: weekStart, end: weekEnd };
        }
      };

      const paymentPeriod = query.payment_period || 'daily';
      const returnPaymentPeriod = query.return_payment_period || 'daily';
      const topProductsPeriod = query.top_products_period || 'daily';
      const paymentDateRange = getDateRange(paymentPeriod);
      const returnPaymentDateRange = getDateRange(returnPaymentPeriod);
      const topProductsDateRange = getDateRange(topProductsPeriod);

      // Timestamps are stored in UTC; group them by business-local day
      const tz = businessTimeZone();

      const expiringUntil = new Date(todayEnd);
      expiringUntil.setDate(expiringUntil.getDate() + 30);

      const branchFilter = query.branch_id
        ? { branch_id: query.branch_id }
        : {};

      const baseWhere = {
        consumer_id: consumerId,
        sale_type: 'sale',
        payment_status: { not: 'cancelled' },
        deleted_at: null, // Soft-deleted sales never count towards analytics
        ...branchFilter,
      };

      // Returns are counted in the period they were refunded in — the original
      // sale row is never rewritten.
      const returnBaseWhere = {
        consumer_id: consumerId,
        ...branchFilter,
      };

      const weeklyReturnWhere = {
        ...returnBaseWhere,
        return_date: { gte: weekStart, lte: weekEnd },
      };

      const todayReturnWhere = {
        ...returnBaseWhere,
        return_date: { gte: todayStart, lte: todayEnd },
      };

      // Online orders of the Online Store count from their confirmation and come off when cancelled (D-091)
      const week = { gte: weekStart, lte: weekEnd };
      const today = { gte: todayStart, lte: todayEnd };
      const weeklyWhere = countedWhenSavedIn(baseWhere, week);
      const todayWhere = countedWhenSavedIn(baseWhere, today);

      const expiringBatchWhere = {
        variant: { product: { consumer_id: consumerId } },
        expiry_date: { gte: todayStart, lte: expiringUntil },
        quantity: { gt: 0 },
        ...branchFilter,
      };

      const topProductsWhere = {
        ...baseWhere,
        AND: [
          countedInPeriod({
            gte: topProductsDateRange.start,
            lte: topProductsDateRange.end,
          }),
        ],
      };

      const rawSqlConditions = [
        Prisma.sql`consumer_id = ${consumerId}`,
        Prisma.sql`sale_type = 'sale'`,
        Prisma.sql`payment_status <> 'cancelled'`,
        Prisma.sql`deleted_at IS NULL`,
        Prisma.sql`stock_mode = 'LEGACY_DEDUCTED'`,
        Prisma.sql`sale_date BETWEEN ${weekStart} AND ${weekEnd}`,
      ];
      if (query.branch_id) {
        rawSqlConditions.push(Prisma.sql`branch_id = ${query.branch_id}`);
      }

      const rawWhereClause = Prisma.join(rawSqlConditions, ' AND ');

      const rawReturnConditions = [
        Prisma.sql`consumer_id = ${consumerId}`,
        Prisma.sql`return_date BETWEEN ${weekStart} AND ${weekEnd}`,
      ];
      if (query.branch_id) {
        rawReturnConditions.push(Prisma.sql`branch_id = ${query.branch_id}`);
      }

      const rawReturnWhereClause = Prisma.join(rawReturnConditions, ' AND ');
      const [
        weeklyAgg,
        todayAgg,
        weeklyReturnAgg,
        todayReturnAgg,
        weeklyReturnsByDay,
        weeklySalesByDay,
        paymentBreakdown,
        returnPaymentBreakdown,
        topProductsGrouped,
        lowStockItems,
        outOfStockCount,
        expiringBatches,
        totalExpiringCount,
        weekOrders,
        dayOrders,
        weekCancelRefunds,
        dayCancelRefunds,
        paymentCancelRefunds,
        weekReturnCash,
        dayReturnCash,
      ] = await Promise.all([
        this.prisma.sale.aggregate({
          where: weeklyWhere,
          _count: { id: true },
          _sum: { total_amount: true, received_amount: true },
        }),

        this.prisma.sale.aggregate({
          where: todayWhere,
          _count: { id: true },
          _sum: { total_amount: true, received_amount: true },
        }),

        this.prisma.return.aggregate({
          where: weeklyReturnWhere,
          _count: { id: true },
          _sum: { total_refund: true, total_exchange: true },
        }),

        this.prisma.return.aggregate({
          where: todayReturnWhere,
          _count: { id: true },
          _sum: { total_refund: true, total_exchange: true },
        }),

        this.prisma.$queryRaw<
          Array<{ date: string; return_count: bigint; total_refund: number }>
        >`
          SELECT
            DATE((return_date AT TIME ZONE 'UTC') AT TIME ZONE ${tz})::text AS date,
            COUNT(*)                       AS return_count,
            COALESCE(SUM(total_refund), 0) AS total_refund
          FROM "returns"
          WHERE ${rawReturnWhereClause}
          GROUP BY 1
          ORDER BY 1 ASC
        `,

        // DB-side groupBy on date string avoids pulling every row
        this.prisma.$queryRaw<
          Array<{ date: string; sales_count: bigint; total_amount: number }>
        >`
          SELECT
            DATE((sale_date AT TIME ZONE 'UTC') AT TIME ZONE ${tz})::text AS date,
            COUNT(*)                       AS sales_count,
            COALESCE(SUM(total_amount), 0) AS total_amount
          FROM "sales"
          WHERE ${rawWhereClause}
          GROUP BY 1
          ORDER BY 1 ASC
        `,

        this.prisma.salePayment.groupBy({
          by: ['payment_method'],
          where: {
            created_at: {
              gte: paymentDateRange.start,
              lte: paymentDateRange.end,
            },
            sale: {
              consumer_id: consumerId,
              sale_type: 'sale',
              payment_status: { not: 'cancelled' },
              deleted_at: null,
              ...branchFilter,
            },
          },
          _sum: { amount: true },
          _count: { _all: true },
          orderBy: [{ _sum: { amount: 'desc' } }, { payment_method: 'asc' }],
        }),

        this.prisma.returnPayment.groupBy({
          by: ['payment_method'],
          where: {
            created_at: {
              gte: returnPaymentDateRange.start,
              lte: returnPaymentDateRange.end,
            },
            return_record: {
              consumer_id: consumerId,
              ...branchFilter,
            },
          },
          _sum: { amount: true },
          _count: { _all: true },
          orderBy: [{ _sum: { amount: 'desc' } }, { payment_method: 'asc' }],
        }),

        this.prisma.saleItem.groupBy({
          by: ['variant_id'],
          where: { sale: topProductsWhere },
          _sum: { quantity: true, line_total: true },
          orderBy: [{ _sum: { quantity: 'desc' } }, { variant_id: 'asc' }],
          take: 5,
        }),

        this.inventoryService.getLowStockItems(consumerId, query.branch_id),
        this.inventoryService.getOutOfStockCount(consumerId, query.branch_id),

        this.prisma.inventoryBatch.findMany({
          where: expiringBatchWhere,
          select: {
            id: true,
            batch_number: true,
            quantity: true,
            expiry_date: true,
            variant: {
              select: {
                name: true,
                product: { select: { name: true } },
              },
            },
            branch: { select: { name: true } },
          },
          orderBy: [{ expiry_date: 'asc' }, { id: 'asc' }],
          take: 5,
        }),

        this.prisma.inventoryBatch.count({ where: expiringBatchWhere }),

        orderMovement(this.prisma, baseWhere, week, {
          total_amount: true,
          received_amount: true,
        }),
        orderTotals(this.prisma, baseWhere, today),
        // Refunds of cancelled web orders (D-134), on the day the gateway confirmed them
        cancelRefundsIn(
          this.prisma,
          consumerId,
          { gte: weekStart, lte: weekEnd },
          query.branch_id,
        ),
        cancelRefundsIn(
          this.prisma,
          consumerId,
          { gte: todayStart, lte: todayEnd },
          query.branch_id,
        ),
        cancelRefundsIn(
          this.prisma,
          consumerId,
          { gte: paymentDateRange.start, lte: paymentDateRange.end },
          query.branch_id,
        ),
        // Money handed back for Returns (cash and digital), the same rows End of Day takes off its net money collected
        this.returnCashRefunds(consumerId, weekStart, weekEnd, query.branch_id),
        this.returnCashRefunds(
          consumerId,
          todayStart,
          todayEnd,
          query.branch_id,
        ),
      ]);
      const weekTotals = totalsOf(weekOrders, week);

      // variant enrichment for top products (single batched query)
      const variantIds = topProductsGrouped.map((item) => item.variant_id);
      const variants = variantIds.length
        ? await this.prisma.productVariant.findMany({
            where: { id: { in: variantIds } },
            select: {
              id: true,
              name: true,
              sku: true,
              product: { select: { name: true } },
            },
          })
        : [];

      const variantMap = new Map(variants.map((v) => [v.id, v]));

      // Build response
      const refundsByDate = new Map(
        weeklyReturnsByDay.map((row) => [
          row.date,
          {
            count: Number(row.return_count),
            amount: Number(row.total_refund),
          },
        ]),
      );

      const salesByDate = new Map(
        weeklySalesByDay.map((row) => [
          row.date,
          {
            count: Number(row.sales_count),
            amount: Number(row.total_amount),
          },
        ]),
      );
      for (const { confirmed_at, sale } of weekOrders.confirmed) {
        const date = toLocalDateString(confirmed_at);
        const day = salesByDate.get(date) ?? { count: 0, amount: 0 };
        salesByDate.set(date, {
          count: day.count + 1,
          amount: day.amount + Number(sale.total_amount),
        });
      }
      const cancelledByDate = new Map<string, number>();
      for (const { reversed_at, sale } of weekOrders.cancelled) {
        const date = toLocalDateString(reversed_at!);
        cancelledByDate.set(
          date,
          (cancelledByDate.get(date) ?? 0) + Number(sale.total_amount),
        );
      }

      const trendDates = Array.from(
        new Set([
          ...salesByDate.keys(),
          ...cancelledByDate.keys(),
          ...weeklyReturnsByDay.map((row) => row.date),
        ]),
      ).sort();

      const weeklySalesTrend: SalesTrendPoint[] = trendDates.map((date) => {
        const sales = salesByDate.get(date) ?? { count: 0, amount: 0 };
        const refunds = refundsByDate.get(date) ?? { count: 0, amount: 0 };

        return {
          date,
          sales_count: sales.count,
          total_amount: sales.amount,
          returns_count: refunds.count,
          returns_amount: refunds.amount,
          cancelled_amount: cancelledByDate.get(date) ?? 0,
          net_amount:
            sales.amount - refunds.amount - (cancelledByDate.get(date) ?? 0),
        };
      });

      const topProducts = topProductsGrouped.map((item) => {
        const variant = variantMap.get(item.variant_id);
        return {
          variant_id: item.variant_id,
          variant_name: variant?.name ?? 'Unknown Variant',
          product_name: variant?.product?.name ?? 'Unknown Product',
          sku: variant?.sku ?? undefined,
          total_quantity: Number(item._sum.quantity ?? 0),
          total_amount: Number(item._sum.line_total ?? 0),
        };
      });

      const cancelRefundBreakdown = paymentCancelRefunds.confirmed.length
        ? [
            {
              payment_method: 'ONLINE_GATEWAY',
              total_amount: sumRefunds(paymentCancelRefunds.confirmed),
              transaction_count: paymentCancelRefunds.confirmed.length,
            },
          ]
        : [];
      const paymentMethodBreakdown = paymentBreakdown.map((item) => ({
        payment_method: item.payment_method,
        total_amount: Number(item._sum.amount ?? 0),
        transaction_count: item._count._all,
      }));

      const returnPaymentMethodBreakdown = returnPaymentBreakdown.map(
        (item) => ({
          payment_method: item.payment_method,
          total_amount: Number(item._sum.amount ?? 0),
          transaction_count: item._count._all,
        }),
      );

      const lowStock = {
        total_critical_items: lowStockItems.length,
        out_of_stock_items: outOfStockCount,
        items: lowStockItems.slice(0, 5).map((item: any) => ({
          variant_id: item.id,
          product_name: item.product?.name ?? 'Unknown Product',
          variant_name: item.name ?? 'Unknown Variant',
          sku: item.sku ?? undefined,
          alert_quantity: item.alert_quantity ?? 0,
          total_stock: item.total_stock ?? 0,
          shortage: item.shortage ?? 0,
          affected_branch_name: item.affected_branch_name,
        })),
      };

      const expiringItems = {
        total_expiring_items: totalExpiringCount,
        items: expiringBatches.map((batch) => ({
          batch_id: batch.id,
          product_name: batch.variant?.product?.name ?? 'Unknown Product',
          variant_name: batch.variant?.name ?? 'Unknown Variant',
          batch_number: batch.batch_number,
          quantity: asQty(batch.quantity),
          expiry_date: (batch.expiry_date ?? new Date()).toISOString(),
          branch_name: batch.branch?.name,
        })),
      };

      const weeklySaved = Number(weeklyAgg._sum.total_amount ?? 0);
      const todaySaved = Number(todayAgg._sum.total_amount ?? 0);
      const weeklySavedPaid = Number(weeklyAgg._sum.received_amount ?? 0);
      const todaySavedPaid = Number(todayAgg._sum.received_amount ?? 0);
      const weeklyGross = weeklySaved + weekTotals.total;
      const todayGross = todaySaved + dayOrders.total;
      // A refund of a cancelled web order comes off the money collected, never off net sale (the cancellation already did).
      // Only an order that was counted as a sale has its money in "collected"; one cancelled before Confirmed never had.
      const weeklyCancelRefunds = sumRefunds(weekCancelRefunds.confirmed, true);
      const todayCancelRefunds = sumRefunds(dayCancelRefunds.confirmed, true);
      // Money handed back for Returns also comes off (same as End of Day). Returns refunds have a return of their own
      // (return_id set), so they are never also counted as cancel refunds.
      const weeklyReceived =
        weeklySavedPaid +
        weekTotals.received -
        weeklyCancelRefunds -
        weekReturnCash;
      const todayReceived =
        todaySavedPaid +
        dayOrders.received -
        todayCancelRefunds -
        dayReturnCash;
      // A cancelled order owes nothing
      const weeklyDue = Math.max(
        0,
        weeklySaved +
          weekTotals.openTotal -
          weeklySavedPaid -
          weekTotals.openReceived,
      );
      const todayDue = Math.max(
        0,
        todaySaved +
          dayOrders.openTotal -
          todaySavedPaid -
          dayOrders.openReceived,
      );
      const weeklyRefunds = Number(weeklyReturnAgg._sum.total_refund ?? 0);
      const todayRefunds = Number(todayReturnAgg._sum.total_refund ?? 0);
      const weeklyExchanges = Number(weeklyReturnAgg._sum.total_exchange ?? 0);
      const todayExchanges = Number(todayReturnAgg._sum.total_exchange ?? 0);
      const weeklyReturnsTotal = weeklyRefunds + weeklyExchanges;
      const todayReturnsTotal = todayRefunds + todayExchanges;

      return {
        summary: {
          // weekly_total_sale / today_total_sale stay GROSS so they reconcile
          // with the sales list; returns, collections, and net are reported alongside.
          weekly_total_sale: weeklyGross,
          weekly_collected: weeklyReceived,
          weekly_due: weeklyDue,
          weekly_transactions: (weeklyAgg._count.id ?? 0) + weekTotals.count,
          weekly_cancelled_total: weekTotals.cancelledTotal,
          weekly_return_cash_refunds: weekReturnCash,
          weekly_cancel_refunds: weeklyCancelRefunds,
          weekly_pending_cancel_refunds: sumRefunds(weekCancelRefunds.pending),
          weekly_returns_total: weeklyReturnsTotal,
          weekly_refunds_total: weeklyRefunds,
          weekly_exchanges_total: weeklyExchanges,
          weekly_returns_count: weeklyReturnAgg._count.id ?? 0,
          weekly_net_sale:
            weeklyGross - weeklyRefunds - weekTotals.cancelledTotal,
          today_total_sale: todayGross,
          today_collected: todayReceived,
          today_due: todayDue,
          today_transactions: (todayAgg._count.id ?? 0) + dayOrders.count,
          today_cancelled_total: dayOrders.cancelledTotal,
          today_return_cash_refunds: dayReturnCash,
          today_cancel_refunds: todayCancelRefunds,
          today_pending_cancel_refunds: sumRefunds(dayCancelRefunds.pending),
          today_returns_total: todayReturnsTotal,
          today_refunds_total: todayRefunds,
          today_exchanges_total: todayExchanges,
          today_returns_count: todayReturnAgg._count.id ?? 0,
          today_net_sale: todayGross - todayRefunds - dayOrders.cancelledTotal,
        },
        weekly_sales_trend: weeklySalesTrend,
        payment_method_breakdown: paymentMethodBreakdown,
        return_payment_breakdown: returnPaymentMethodBreakdown,
        cancel_refund_breakdown: cancelRefundBreakdown,
        top_products: topProducts,
        low_stock: lowStock,
        expiring_items: expiringItems,
      };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      if (error instanceof ForbiddenException) throw error;

      this.logger.error(
        `Error fetching dashboard analytics for consumer ${consumerId}`,
        (error as Error).stack,
      );
      throw new HttpException(
        'Failed to fetch dashboard analytics',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Money paid back to customers for Returns in a window: the cash and digital return payments of returns dated in it. Store
   * credit, exchange value and the delivery-partner tender are not money leaving the till, so they stay out, exactly as in
   * End of Day's `net_money_collected`.
   */
  private async returnCashRefunds(
    consumerId: number,
    from: Date,
    to: Date,
    branchId?: number,
  ): Promise<number> {
    const agg = await this.prisma.returnPayment.aggregate({
      where: {
        payment_method: { notIn: ['CREDIT', 'EXCHANGE', 'DELIVERY_PARTNER'] },
        return_record: {
          consumer_id: consumerId,
          return_date: { gte: from, lte: to },
          ...(branchId ? { branch_id: branchId } : {}),
        },
      },
      _sum: { amount: true },
    });
    return Number(agg._sum.amount ?? 0);
  }
}
