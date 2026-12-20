import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toLocalDateString } from '../../common/utils/business-time.util';
import {
  everCountedIn,
  orderMovement,
} from '../../consumer/sales/revenue-queries';
import { PrismaService } from '../../prisma/prisma.service';
import { asQty } from '../../common/utils/quantity';

/** The longest period one report covers */
export const REPORT_MAX_DAYS = 400;

const DIRECT = null;

const saleSelect = {
  id: true,
  total_amount: true,
  shipping_cost: true,
  online_order_meta: {
    select: {
      utm_source: true,
      utm_medium: true,
      utm_campaign: true,
      fbclid: true,
      gclid: true,
    },
  },
  items: {
    select: {
      id: true,
      quantity: true,
      batch: { select: { cost_price: true } },
      batch_allocations: {
        select: {
          quantity: true,
          batch: { select: { cost_price: true } },
        },
      },
    },
  },
  returns_as_original: {
    select: {
      due_reduction: true,
    },
  },
} satisfies Prisma.SaleSelect;

type ReportSale = Prisma.SaleGetPayload<{ select: typeof saleSelect }>;

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const money = (value: number) => (value / 100).toFixed(2);

/** What one unit of a sold line cost the shop, from the batches it came from; null when no batch is left to say */
export function unitCost(item: ReportSale['items'][number]): number | null {
  let units = 0;
  let total = 0;
  let missing = false;
  for (const part of item.batch_allocations) {
    if (!part.batch) {
      missing = true;
      continue;
    }
    units += asQty(part.quantity);
    total += asQty(part.quantity) * cents(part.batch.cost_price);
  }
  if (units > 0 && !missing) return total / units;
  if (!item.batch_allocations.length && item.batch) {
    return cents(item.batch.cost_price);
  }
  return null;
}

/** The source and campaign an order is reported under */
export function attributionOf(meta: ReportSale['online_order_meta']) {
  const source =
    meta?.utm_source?.trim().toLowerCase() ||
    (meta?.fbclid ? 'facebook' : meta?.gclid ? 'google' : DIRECT);
  return {
    source,
    medium: meta?.utm_medium?.trim().toLowerCase() || null,
    campaign: meta?.utm_campaign?.trim() || null,
  };
}

interface Totals {
  orders: number;
  cancelled_orders: number;
  sales: number;
  cancelled: number;
  returned: number;
  /** Goods without delivery, after cancellations and returns */
  goods: number;
  cost: number;
  units_without_cost: number;
}

const empty = (): Totals => ({
  orders: 0,
  cancelled_orders: 0,
  sales: 0,
  cancelled: 0,
  returned: 0,
  goods: 0,
  cost: 0,
  units_without_cost: 0,
});

function view(t: Totals) {
  const profit = t.goods - Math.round(t.cost);
  return {
    orders: t.orders,
    cancelled_orders: t.cancelled_orders,
    sales: money(t.sales),
    cancelled: money(t.cancelled),
    returned: money(t.returned),
    net_sales: money(t.sales - t.cancelled - t.returned),
    cost: money(Math.round(t.cost)),
    profit: money(profit),
    units_without_cost: t.units_without_cost,
  };
}

/**
 * Sales by campaign (PLAN 27.6), from the shop's own web orders. It follows the Confirmed-sales rule of every other report
 * (D-091): an order counts on the day it is confirmed, one cancelled on a later day comes off on that day, and returns come
 * off on their own day. Profit is the goods sold (without delivery charges) less what those units cost in their batches.
 */
@Injectable()
export class CampaignReportService {
  constructor(private readonly prisma: PrismaService) {}

  private range(from: string, to: string) {
    const parse = (day: string, end: boolean) => {
      const [y, m, d] = day.split('-').map(Number);
      const date = end
        ? new Date(y, m - 1, d, 23, 59, 59, 999)
        : new Date(y, m - 1, d);
      if (toLocalDateString(date) !== day) {
        throw new BadRequestException('Choose real dates.');
      }
      return date;
    };
    const gte = parse(from, false);
    const lte = parse(to, true);
    if (gte > lte) {
      throw new BadRequestException(
        'The start date must be before the end date.',
      );
    }
    if (lte.getTime() - gte.getTime() > REPORT_MAX_DAYS * 86_400_000) {
      throw new BadRequestException('Choose a period of 400 days or less.');
    }
    return { gte, lte };
  }

  async report(
    consumerId: number,
    from: string,
    to: string,
    groupBy: 'campaign' | 'source' = 'campaign',
  ) {
    const period = this.range(from, to);
    const web: Prisma.SaleWhereInput = {
      consumer_id: consumerId,
      sale_type: 'sale',
      deleted_at: null,
      online_order_meta: { is: { source: 'WEB' } },
    };
    const [movement, returns] = await Promise.all([
      orderMovement(this.prisma, web, period, saleSelect),
      this.prisma.return.findMany({
        where: {
          consumer_id: consumerId,
          return_date: period,
          // Returns of web orders that counted at some time up to the end of the period
          original_sale: {
            ...web,
            AND: [everCountedIn({ lte: period.lte })],
          },
        },
        orderBy: { id: 'asc' },
        select: {
          total_refund: true,
          total_exchange: true,
          due_reduction: true,
          items: { select: { sale_item_id: true, quantity: true } },
          original_sale: { select: saleSelect },
        },
      }),
    ]);

    const groups = new Map<
      string,
      {
        source: string | null;
        medium: Set<string>;
        campaign: string | null;
        totals: Totals;
      }
    >();
    const total = empty();
    const bucket = (sale: ReportSale) => {
      const { source, medium, campaign } = attributionOf(
        sale.online_order_meta,
      );
      const named = groupBy === 'campaign' ? campaign : null;
      const key = JSON.stringify([source, named]);
      let group = groups.get(key);
      if (!group) {
        group = {
          source,
          medium: new Set(),
          campaign: named,
          totals: empty(),
        };
        groups.set(key, group);
      }
      if (medium) group.medium.add(medium);
      return group.totals;
    };

    // A due-cancelling return lowers the sale's total afterwards, so the invoiced amount adds it back (as the business report does)
    const invoiced = (sale: ReportSale) =>
      cents(sale.total_amount) +
      sale.returns_as_original.reduce(
        (sum, r) => sum + cents(r.due_reduction),
        0,
      );
    const costOf = (sale: ReportSale) => {
      let cost = 0;
      let unknown = 0;
      for (const item of sale.items) {
        const unit = unitCost(item);
        if (unit === null) unknown += asQty(item.quantity);
        else cost += unit * asQty(item.quantity);
      }
      return { cost, unknown };
    };

    for (const [spells, sign] of [
      [movement.confirmed, 1],
      [movement.cancelled, -1],
    ] as const) {
      for (const { sale } of spells) {
        const amount = invoiced(sale);
        const { cost, unknown } = costOf(sale);
        for (const totals of [bucket(sale), total]) {
          if (sign === 1) {
            totals.orders += 1;
            totals.sales += amount;
          } else {
            totals.cancelled_orders += 1;
            totals.cancelled += amount;
          }
          totals.goods += sign * (amount - cents(sale.shipping_cost));
          totals.cost += sign * cost;
          totals.units_without_cost += sign * unknown;
        }
      }
    }

    for (const row of returns) {
      const sale = row.original_sale;
      const value =
        cents(row.total_refund) +
        cents(row.total_exchange) +
        cents(row.due_reduction);
      let cost = 0;
      let unknown = 0;
      for (const returned of row.items) {
        const item = sale.items.find((i) => i.id === returned.sale_item_id);
        const unit = item ? unitCost(item) : null;
        if (unit === null) unknown += asQty(returned.quantity);
        else cost += unit * asQty(returned.quantity);
      }
      for (const totals of [bucket(sale), total]) {
        totals.returned += value;
        totals.goods -= value;
        totals.cost -= cost;
        totals.units_without_cost -= unknown;
      }
    }

    const rows = [...groups.values()]
      .map((group) => ({
        source: group.source,
        medium: [...group.medium].sort().join(', ') || null,
        campaign: group.campaign,
        ...view(group.totals),
      }))
      // Biggest first; the names break ties so the order never changes between calls
      .sort(
        (a, b) =>
          Number(b.net_sales) - Number(a.net_sales) ||
          b.orders - a.orders ||
          (a.source ?? '').localeCompare(b.source ?? '') ||
          (a.campaign ?? '').localeCompare(b.campaign ?? ''),
      );
    return { from, to, group_by: groupBy, rows, totals: view(total) };
  }
}
