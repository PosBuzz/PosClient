import { Prisma } from '@prisma/client';

/**
 * The where-clauses every sales figure uses to decide which sales count, and on which day (D-091). A sale counts from
 * its `sale_date`, except a hold-then-deduct online order, which counts through its `sale_revenue_periods`.
 */
export interface DateRange {
  gte?: Date;
  lte?: Date;
}

type Db = Pick<Prisma.TransactionClient, 'saleRevenuePeriod'>;

/** Sales that count from the moment they are saved */
export const COUNTED_WHEN_SAVED = {
  stock_mode: 'LEGACY_DEDUCTED' as const,
};

/** Sales that count as of now: for lists, balances still owed and other present-day figures */
export function countedNow(): Prisma.SaleWhereInput {
  return { OR: [COUNTED_WHEN_SAVED, { confirmed_at: { not: null } }] };
}

/** Sales that counted at any time in the period, one row per sale, including those taken off again later */
export function everCountedIn(range: DateRange): Prisma.SaleWhereInput {
  return {
    OR: [
      { ...COUNTED_WHEN_SAVED, sale_date: range },
      { revenue_periods: { some: { confirmed_at: range } } },
    ],
  };
}

/** An online order that is cancelled, returned or moved back before Confirmed after it had counted */
export function isUncounted(sale: {
  stock_mode?: string | null;
  confirmed_at?: Date | null;
}): boolean {
  return sale.stock_mode === 'HOLD_THEN_DEDUCT' && !sale.confirmed_at;
}

/**
 * One row per sale counted in the period and still counted at its end: for rankings and per-sale detail, where an
 * order confirmed twice must not appear twice. Money totals use `countedWhenSavedIn` plus `orderMovement`.
 */
export function countedInPeriod(range: DateRange): Prisma.SaleWhereInput {
  return {
    OR: [
      { ...COUNTED_WHEN_SAVED, sale_date: range },
      {
        revenue_periods: {
          some: {
            confirmed_at: range,
            OR: [
              { reversed_at: null },
              ...(range.lte ? [{ reversed_at: { gt: range.lte } }] : []),
            ],
          },
        },
      },
    ],
  };
}

/** Sales that count in the period by their sale date; online orders of the Online Store come from `orderMovement` */
export function countedWhenSavedIn(
  where: Prisma.SaleWhereInput,
  range: DateRange,
): Prisma.SaleWhereInput {
  return { ...where, ...COUNTED_WHEN_SAVED, sale_date: range };
}

/**
 * Online orders that began and stopped counting in the period, one entry per spell. `sale` filters the orders (shop,
 * branch, salesperson ...) and must not filter by date.
 */
export async function orderMovement<S extends Prisma.SaleSelect>(
  db: Db,
  sale: Prisma.SaleWhereInput,
  range: DateRange,
  select: S,
) {
  type Spell = {
    confirmed_at: Date;
    reversed_at: Date | null;
    sale: Prisma.SaleGetPayload<{ select: S }>;
  };
  const read = (where: Prisma.SaleRevenuePeriodWhereInput) =>
    db.saleRevenuePeriod.findMany({
      where: { ...where, sale },
      orderBy: { id: 'asc' },
      select: {
        confirmed_at: true,
        reversed_at: true,
        sale: { select },
      },
    }) as unknown as Promise<Spell[]>;
  const [confirmed, cancelled] = await Promise.all([
    read({ confirmed_at: range }),
    read({ reversed_at: range }),
  ]);
  return { confirmed, cancelled };
}

type Money = {
  total_amount: Prisma.Decimal | number;
  received_amount: Prisma.Decimal | number;
};
type MoneySpell = {
  confirmed_at: Date;
  reversed_at: Date | null;
  sale: Money;
};

/** The totals of a movement: what the period gained, and what was taken off it again */
export function totalsOf(
  {
    confirmed,
    cancelled,
  }: { confirmed: MoneySpell[]; cancelled: MoneySpell[] },
  range: DateRange,
) {
  const sum = (list: MoneySpell[], key: keyof Money) =>
    list.reduce((total, row) => total + Number(row.sale[key]), 0);
  // Still counted at the end of the period: only these can still be owed
  const open = confirmed.filter(
    (row) => !row.reversed_at || (range.lte && row.reversed_at > range.lte),
  );
  return {
    count: confirmed.length,
    total: sum(confirmed, 'total_amount'),
    received: sum(confirmed, 'received_amount'),
    openTotal: sum(open, 'total_amount'),
    openReceived: sum(open, 'received_amount'),
    cancelledCount: cancelled.length,
    cancelledTotal: sum(cancelled, 'total_amount'),
  };
}

export async function orderTotals(
  db: Db,
  sale: Prisma.SaleWhereInput,
  range: DateRange,
) {
  return totalsOf(
    await orderMovement(db, sale, range, {
      total_amount: true,
      received_amount: true,
    }),
    range,
  );
}
