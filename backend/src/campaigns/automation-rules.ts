import type { AutomationTrigger } from '@prisma/client';

/**
 * What each Release 1 automation trigger needs and how it fires (PLAN section 23.2). Pure data and functions.
 *
 * Event triggers (`AFTER_SALE`, `ORDER_STATUS`) fire from the outbox. The rest are date based: a daily job per shop looks at
 * the customers whose date has come. Each firing has a key, and (automation, customer, key) is unique, so a repeated event or
 * a second run of the daily job never sends twice.
 */

export const EVENT_TRIGGERS: readonly AutomationTrigger[] = [
  'AFTER_SALE',
  'ORDER_STATUS',
];
export const DAILY_TRIGGERS: readonly AutomationTrigger[] = [
  'DAYS_SINCE_LAST_PURCHASE',
  'DAYS_AFTER_FIRST_PURCHASE',
  'BIRTHDAY',
  'POINTS_REACHED',
  'DUE_REMINDER',
];

/**
 * Route per trigger (PLAN 22.4: decided by the message type, never by the user). Only messages the customer's own activity
 * causes and that carry no offer go on the transactional route. Everything else is promotional: opt-outs, the weekly cap and
 * the content check apply.
 */
export const TRANSACTIONAL_TRIGGERS: readonly AutomationTrigger[] = [
  'DUE_REMINDER',
  'ORDER_STATUS',
];
export const isTransactionalTrigger = (trigger: AutomationTrigger) =>
  TRANSACTIONAL_TRIGGERS.includes(trigger);

export const ORDER_STATUSES = [
  'CONFIRMED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  AFTER_SALE: 'After a sale',
  DAYS_SINCE_LAST_PURCHASE: 'Days since the last purchase (win-back)',
  DAYS_AFTER_FIRST_PURCHASE: 'Days after the first purchase (welcome)',
  BIRTHDAY: 'Birthday',
  POINTS_REACHED: 'Reward points reach a number',
  DUE_REMINDER: 'Reminder for an unpaid balance',
  ORDER_STATUS: 'Online order status changed',
};

export interface TriggerParams {
  days?: number;
  before_days?: number;
  points?: number;
  to_status?: (typeof ORDER_STATUSES)[number];
}

const int = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) &&
  (value as number) >= min &&
  (value as number) <= max;

/** Cleans the trigger settings. Fields a trigger does not use are dropped. */
export function parseTriggerParams(
  trigger: AutomationTrigger,
  raw: unknown,
): { params: TriggerParams | null; problems: string[] } {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    unknown
  >;
  const problems: string[] = [];
  const params: TriggerParams = {};
  switch (trigger) {
    case 'AFTER_SALE':
      break;
    case 'DAYS_SINCE_LAST_PURCHASE':
    case 'DAYS_AFTER_FIRST_PURCHASE':
    case 'DUE_REMINDER':
      if (int(input.days, 1, 730)) params.days = input.days;
      else problems.push('Choose the number of days (1 to 730).');
      break;
    case 'BIRTHDAY':
      if (input.before_days === undefined || input.before_days === null) {
        params.before_days = 0;
      } else if (int(input.before_days, 0, 30)) {
        params.before_days = input.before_days;
      } else problems.push('Days before the birthday must be 0 to 30.');
      break;
    case 'POINTS_REACHED':
      if (int(input.points, 1, 10_000_000)) params.points = input.points;
      else problems.push('Choose the points number.');
      break;
    case 'ORDER_STATUS':
      if ((ORDER_STATUSES as readonly unknown[]).includes(input.to_status)) {
        params.to_status = input.to_status as TriggerParams['to_status'];
      } else problems.push('Choose Confirmed, Out for delivery or Delivered.');
      break;
  }
  return { params: problems.length ? null : params, problems };
}

/** Days the daily job looks back, so a day the worker was down is caught up. The unique key stops a second message. */
export const CATCH_UP_DAYS = 7;

/** Keys of one firing */
export const occurrenceKey = {
  sale: (saleId: number) => `sale:${saleId}`,
  order: (saleId: number, status: string) => `order:${saleId}:${status}`,
  inactive: (lastPurchaseDay: string) => `inactive:${lastPurchaseDay}`,
  first: () => 'first',
  birthday: (year: number) => `birthday:${year}`,
  points: (lifetimeRedeemed: number) => `points:r${lifetimeRedeemed}`,
  due: (saleId: number) => `due:${saleId}`,
};

/** True when `day` (`YYYY-MM-DD`, Dhaka) is inside the automation's date window; no window means always */
export function insideAutomationWindow(
  day: string,
  start: string | null,
  end: string | null,
): boolean {
  if (start && day < start) return false;
  if (end && day > end) return false;
  return true;
}
