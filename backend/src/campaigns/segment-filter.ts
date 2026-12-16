import { Prisma } from '@prisma/client';
import { normalizeBdMobile } from '../sms/sms-phone';

/**
 * A segment's filter (PLAN section 23.3): customer fields, purchase behaviour, rewards, website orders, or a pasted list.
 * `mode: FILTER` conditions are ANDed; `mode: LIST` is a list of phone numbers the shop typed or uploaded with a consent box.
 */
export interface SegmentFilter {
  mode: 'FILTER' | 'LIST';
  customer_types?: string[];
  has_email?: boolean;
  /** Dhaka days, `YYYY-MM-DD`, inclusive */
  created_from?: string;
  created_to?: string;
  birthday_month?: number;
  min_spent?: number;
  max_spent?: number;
  min_orders?: number;
  max_orders?: number;
  /** Has not bought for at least this many days (and has bought) */
  last_purchase_days_min?: number;
  /** Bought within this many days */
  last_purchase_days_max?: number;
  never_purchased?: boolean;
  min_avg_basket?: number;
  max_avg_basket?: number;
  category_ids?: number[];
  brand_ids?: number[];
  product_ids?: number[];
  branch_ids?: number[];
  has_due?: boolean;
  min_points?: number;
  max_points?: number;
  ordered_online?: boolean;
  /** LIST mode */
  phones?: string[];
  consent?: boolean;
}

export const MAX_LIST_PHONES = 20_000;

const NUMBER_FIELDS = [
  'min_spent',
  'max_spent',
  'min_orders',
  'max_orders',
  'last_purchase_days_min',
  'last_purchase_days_max',
  'min_avg_basket',
  'max_avg_basket',
  'min_points',
  'max_points',
] as const;
const ID_LISTS = [
  'category_ids',
  'brand_ids',
  'product_ids',
  'branch_ids',
] as const;
const BOOLEANS = [
  'has_email',
  'never_purchased',
  'has_due',
  'ordered_online',
] as const;
const ALLOWED = new Set<string>([
  'mode',
  'customer_types',
  'created_from',
  'created_to',
  'birthday_month',
  'phones',
  'consent',
  ...NUMBER_FIELDS,
  ...ID_LISTS,
  ...BOOLEANS,
]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface FilterResult {
  filter: SegmentFilter | null;
  problems: string[];
}

/** Checks and cleans a filter from the screen. Unknown fields are refused, numbers must be sane, phones are normalised. */
export function parseSegmentFilter(raw: unknown): FilterResult {
  const problems: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { filter: null, problems: ['The audience rules are missing.'] };
  }
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!ALLOWED.has(key)) problems.push(`"${key}" is not a rule you can use.`);
  }
  const mode = input.mode === 'LIST' ? 'LIST' : 'FILTER';
  if (
    input.mode !== undefined &&
    input.mode !== 'LIST' &&
    input.mode !== 'FILTER'
  ) {
    problems.push('Choose a rules audience or a list of numbers.');
  }
  const out: SegmentFilter = { mode };

  if (mode === 'LIST') {
    if (input.consent !== true) {
      problems.push(
        'Confirm that the people on this list agreed to receive your messages.',
      );
    }
    const phones = Array.isArray(input.phones) ? input.phones : [];
    const clean = new Set<string>();
    let bad = 0;
    for (const entry of phones) {
      const phone = typeof entry === 'string' ? normalizeBdMobile(entry) : null;
      if (phone) clean.add(phone);
      else bad += 1;
    }
    if (clean.size === 0) {
      problems.push('Add at least one valid mobile number.');
    }
    if (clean.size > MAX_LIST_PHONES) {
      problems.push(`A list may hold at most ${MAX_LIST_PHONES} numbers.`);
    }
    if (bad) {
      problems.push(`${bad} number(s) are not Bangladeshi mobile numbers.`);
    }
    out.phones = [...clean];
    out.consent = true;
    return { filter: problems.length ? null : out, problems };
  }

  for (const key of NUMBER_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 1e9
    ) {
      problems.push(`${key} must be a number from 0 up.`);
    } else out[key] = value;
  }
  for (const [low, high] of [
    ['min_spent', 'max_spent'],
    ['min_orders', 'max_orders'],
    ['min_avg_basket', 'max_avg_basket'],
    ['min_points', 'max_points'],
  ] as const) {
    if (
      out[low] !== undefined &&
      out[high] !== undefined &&
      out[low] > out[high]
    ) {
      problems.push(`${low} is more than ${high}.`);
    }
  }
  if (
    out.last_purchase_days_min !== undefined &&
    out.last_purchase_days_max !== undefined &&
    out.last_purchase_days_min > out.last_purchase_days_max
  ) {
    problems.push(
      'last_purchase_days_min is more than last_purchase_days_max.',
    );
  }
  for (const key of ID_LISTS) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (
      !Array.isArray(value) ||
      value.length > 200 ||
      value.some((id) => !Number.isInteger(id) || id < 1)
    ) {
      problems.push(`${key} must be a list of up to 200 ids.`);
    } else if (value.length) out[key] = [...new Set(value as number[])];
  }
  for (const key of BOOLEANS) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'boolean') problems.push(`${key} must be yes or no.`);
    else out[key] = value;
  }
  if (input.customer_types !== undefined && input.customer_types !== null) {
    const types = input.customer_types;
    if (
      !Array.isArray(types) ||
      types.length > 20 ||
      types.some((t) => typeof t !== 'string' || !t.trim() || t.length > 40)
    ) {
      problems.push('customer_types must be a list of names.');
    } else if (types.length) out.customer_types = types as string[];
  }
  for (const key of ['created_from', 'created_to'] as const) {
    const value = input[key];
    if (value === undefined || value === null || value === '') continue;
    if (
      typeof value !== 'string' ||
      !DAY.test(value) ||
      Number.isNaN(Date.parse(value))
    ) {
      problems.push(`${key} must be a date.`);
    } else out[key] = value;
  }
  if (out.created_from && out.created_to && out.created_from > out.created_to) {
    problems.push('created_from is after created_to.');
  }
  if (input.birthday_month !== undefined && input.birthday_month !== null) {
    const month = input.birthday_month;
    if (
      !Number.isInteger(month) ||
      (month as number) < 1 ||
      (month as number) > 12
    ) {
      problems.push('birthday_month must be 1 to 12.');
    } else out.birthday_month = month as number;
  }
  if (out.never_purchased) {
    const conflicts = [
      'min_spent',
      'min_orders',
      'last_purchase_days_min',
      'last_purchase_days_max',
      'min_avg_basket',
      'has_due',
      'ordered_online',
    ].filter(
      (key) => (out as unknown as Record<string, unknown>)[key] !== undefined,
    );
    if (conflicts.length) {
      problems.push(
        '"Never bought" cannot go with rules about what they bought.',
      );
    }
  }
  return { filter: problems.length ? null : out, problems };
}

/** A sale that counts as a purchase: not deleted, a sale (not a quotation), and an online order only once confirmed (D-091) */
const COUNTED = Prisma.sql`s.deleted_at IS NULL AND s.sale_type = 'sale'
  AND (s.stock_mode = 'LEGACY_DEDUCTED' OR s.confirmed_at IS NOT NULL)`;

/** The conditions of a FILTER segment as SQL fragments over `c` (customers) and `st` (the purchase summary). */
export function segmentConditions(
  filter: SegmentFilter,
  now: Date,
): Prisma.Sql[] {
  const where: Prisma.Sql[] = [];
  if (filter.customer_types?.length) {
    where.push(
      Prisma.sql`c.customer_type = ANY(${filter.customer_types}::text[])`,
    );
  }
  if (filter.has_email !== undefined) {
    where.push(
      filter.has_email
        ? Prisma.sql`(c.email IS NOT NULL AND c.email <> '')`
        : Prisma.sql`(c.email IS NULL OR c.email = '')`,
    );
  }
  if (filter.created_from) {
    where.push(
      Prisma.sql`c.created_at >= (${filter.created_from}::date::timestamp - interval '6 hours')`,
    );
  }
  if (filter.created_to) {
    where.push(
      Prisma.sql`c.created_at < (${filter.created_to}::date::timestamp + interval '18 hours')`,
    );
  }
  if (filter.birthday_month !== undefined) {
    where.push(
      Prisma.sql`EXTRACT(MONTH FROM c.birthday) = ${filter.birthday_month}`,
    );
  }
  const stat = (column: string, op: '>=' | '<=', value: number | undefined) => {
    if (value === undefined) return;
    where.push(
      Prisma.sql`COALESCE(${Prisma.raw(`st.${column}`)}, 0) ${Prisma.raw(op)} ${value}`,
    );
  };
  stat('spent', '>=', filter.min_spent);
  stat('spent', '<=', filter.max_spent);
  stat('orders', '>=', filter.min_orders);
  stat('orders', '<=', filter.max_orders);
  if (filter.min_avg_basket !== undefined) {
    where.push(Prisma.sql`st.avg_basket >= ${filter.min_avg_basket}`);
  }
  if (filter.max_avg_basket !== undefined) {
    where.push(Prisma.sql`st.avg_basket <= ${filter.max_avg_basket}`);
  }
  if (filter.never_purchased) {
    where.push(Prisma.sql`COALESCE(st.orders, 0) = 0`);
  }
  if (filter.last_purchase_days_min !== undefined) {
    where.push(
      Prisma.sql`st.last_at IS NOT NULL AND st.last_at <= ${new Date(now.getTime() - filter.last_purchase_days_min * 86_400_000)}`,
    );
  }
  if (filter.last_purchase_days_max !== undefined) {
    where.push(
      Prisma.sql`st.last_at IS NOT NULL AND st.last_at >= ${new Date(now.getTime() - filter.last_purchase_days_max * 86_400_000)}`,
    );
  }
  if (filter.has_due !== undefined) {
    where.push(
      filter.has_due
        ? Prisma.sql`COALESCE(st.due, 0) > 0`
        : Prisma.sql`COALESCE(st.due, 0) <= 0`,
    );
  }
  if (filter.min_points !== undefined) {
    where.push(
      Prisma.sql`COALESCE(rp.total_points, 0) >= ${filter.min_points}`,
    );
  }
  if (filter.max_points !== undefined) {
    where.push(
      Prisma.sql`COALESCE(rp.total_points, 0) <= ${filter.max_points}`,
    );
  }
  if (filter.ordered_online !== undefined) {
    const exists = Prisma.sql`EXISTS (SELECT 1 FROM sales s WHERE s.customer_id = c.id AND s.is_online_order AND ${COUNTED})`;
    where.push(filter.ordered_online ? exists : Prisma.sql`NOT ${exists}`);
  }
  if (filter.branch_ids?.length) {
    where.push(
      Prisma.sql`EXISTS (SELECT 1 FROM sales s WHERE s.customer_id = c.id AND s.branch_id = ANY(${filter.branch_ids}::int[]) AND ${COUNTED})`,
    );
  }
  const items: Prisma.Sql[] = [];
  if (filter.product_ids?.length) {
    items.push(Prisma.sql`p.id = ANY(${filter.product_ids}::int[])`);
  }
  if (filter.category_ids?.length) {
    items.push(Prisma.sql`p.category_id = ANY(${filter.category_ids}::int[])`);
  }
  if (filter.brand_ids?.length) {
    items.push(Prisma.sql`p.brand_id = ANY(${filter.brand_ids}::int[])`);
  }
  for (const condition of items) {
    where.push(
      Prisma.sql`EXISTS (SELECT 1 FROM sales s JOIN sale_items si ON si.sale_id = s.id JOIN product_variants pv ON pv.id = si.variant_id JOIN products p ON p.id = pv.product_id WHERE s.customer_id = c.id AND ${COUNTED} AND ${condition})`,
    );
  }
  return where;
}

/** The purchase summary joined to each customer: spent, orders, first and last purchase, average basket, and what is still due */
export const STATS_JOIN = Prisma.sql`LEFT JOIN LATERAL (
    SELECT SUM(s.total_amount) AS spent, COUNT(*)::int AS orders, MIN(s.sale_date) AS first_at, MAX(s.sale_date) AS last_at,
           AVG(s.total_amount) AS avg_basket,
           SUM(CASE WHEN s.payment_status IN ('due', 'partial') THEN s.total_amount - s.received_amount ELSE 0 END) AS due
      FROM sales s WHERE s.customer_id = c.id AND ${COUNTED}
  ) st ON TRUE
  LEFT JOIN customer_rewards_points rp ON rp.customer_id = c.id`;

export interface AudienceRow {
  customer_id: number | null;
  name: string | null;
  phone: string;
  points: number;
  due: number;
  last_purchase: Date | null;
}
