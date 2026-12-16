import { CronExpressionParser } from 'cron-parser';
import {
  addDhakaDays,
  daysInMonth,
  dhakaInstant,
  dhakaParts,
  dhakaStartOfDay,
} from './dhaka-time';

export type RecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CRON';

/** The rule of a RECURRING campaign (PLAN 23.1): repeats daily, weekly or monthly, or by a cron expression; always Dhaka time */
export interface Recurrence {
  frequency: RecurrenceFrequency;
  /** Minutes after midnight, Dhaka (not used by CRON) */
  minute?: number;
  /** WEEKLY: 0 (Sunday) to 6 */
  weekdays?: number[];
  /** MONTHLY: 1 to 31; a short month uses its last day */
  day_of_month?: number;
  /** CRON: five fields, evaluated in Asia/Dhaka */
  cron?: string;
}

export interface ScheduleInput {
  kind: 'ONE_TIME' | 'PERIOD' | 'RECURRING';
  start_at: Date | null;
  end_at: Date | null;
  send_minute: number | null;
  recurrence: Recurrence | null;
}

/** Most runs a cron rule may produce a day, so a `* * * * *` rule cannot message the same customers 1,440 times (the frequency cap would hold them anyway) */
export const MIN_CRON_GAP_MS = 3600 * 1000;

const isMinute = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= 1439;

/** Returns the problems with a recurrence rule (empty when it is fine) */
export function validateRecurrence(value: unknown): string[] {
  if (!value || typeof value !== 'object') return ['Choose how it repeats.'];
  const rule = value as Recurrence;
  const problems: string[] = [];
  switch (rule.frequency) {
    case 'DAILY':
      if (!isMinute(rule.minute)) problems.push('Choose the time of day.');
      break;
    case 'WEEKLY':
      if (!isMinute(rule.minute)) problems.push('Choose the time of day.');
      if (
        !Array.isArray(rule.weekdays) ||
        rule.weekdays.length === 0 ||
        rule.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
      ) {
        problems.push('Choose at least one day of the week.');
      }
      break;
    case 'MONTHLY':
      if (!isMinute(rule.minute)) problems.push('Choose the time of day.');
      if (
        !Number.isInteger(rule.day_of_month) ||
        (rule.day_of_month as number) < 1 ||
        (rule.day_of_month as number) > 31
      ) {
        problems.push('Choose the day of the month (1 to 31).');
      }
      break;
    case 'CRON': {
      if (typeof rule.cron !== 'string' || !rule.cron.trim()) {
        problems.push('Write the cron expression.');
        break;
      }
      if (rule.cron.trim().split(/\s+/).length !== 5) {
        problems.push('A cron expression has five fields.');
        break;
      }
      try {
        const it = CronExpressionParser.parse(rule.cron, {
          tz: 'Asia/Dhaka',
          currentDate: new Date('2026-01-01T00:00:00Z'),
        });
        const first = it.next().toDate().getTime();
        const second = it.next().toDate().getTime();
        if (second - first < MIN_CRON_GAP_MS) {
          problems.push('A cron rule may run at most once an hour.');
        }
      } catch {
        problems.push('That cron expression is not valid.');
      }
      break;
    }
    default:
      problems.push('Choose daily, weekly, monthly or cron.');
  }
  return problems;
}

/** The first Dhaka day a schedule may run on, as the start of that day */
function firstDay(input: ScheduleInput, after: Date): Date {
  const from = input.start_at
    ? Math.max(dhakaStartOfDay(input.start_at).getTime(), 0)
    : 0;
  return new Date(Math.max(from, dhakaStartOfDay(after).getTime()));
}

function withinEnd(at: Date, end: Date | null): boolean {
  if (!end) return true;
  return at.getTime() < addDhakaDays(end, 1).getTime();
}

/**
 * The next instant strictly after `after` that a PERIOD or RECURRING campaign runs, or null when it is over. A ONE_TIME
 * campaign has no rule: the caller sets `next_run_at` to its start time. Missed occurrences are not replayed: the scheduler
 * calls this with "now", so a worker that was down for three days runs a daily campaign once, then carries on.
 */
export function nextRunAt(input: ScheduleInput, after: Date): Date | null {
  if (input.kind === 'ONE_TIME') return null;
  const earliest = input.start_at && input.start_at.getTime() > after.getTime();
  let found: Date | null = null;

  if (input.kind === 'PERIOD') {
    if (input.send_minute === null) return null;
    let day = firstDay(input, after);
    for (let guard = 0; guard < 800; guard += 1) {
      const p = dhakaParts(day);
      const at = dhakaInstant(p.year, p.month, p.day, input.send_minute);
      if (at.getTime() > after.getTime()) {
        found = at;
        break;
      }
      day = addDhakaDays(day, 1);
    }
  } else {
    const rule = input.recurrence;
    if (!rule || validateRecurrence(rule).length) return null;
    if (rule.frequency === 'CRON') {
      const base = earliest
        ? new Date((input.start_at as Date).getTime() - 1)
        : after;
      try {
        found = CronExpressionParser.parse(rule.cron as string, {
          tz: 'Asia/Dhaka',
          currentDate: base,
        })
          .next()
          .toDate();
      } catch {
        return null;
      }
    } else {
      let day = firstDay(input, after);
      for (let guard = 0; guard < 800 && !found; guard += 1) {
        const p = dhakaParts(day);
        const matches =
          rule.frequency === 'DAILY' ||
          (rule.frequency === 'WEEKLY' &&
            (rule.weekdays as number[]).includes(p.weekday)) ||
          (rule.frequency === 'MONTHLY' &&
            p.day ===
              Math.min(
                rule.day_of_month as number,
                daysInMonth(p.year, p.month),
              ));
        if (matches) {
          const at = dhakaInstant(p.year, p.month, p.day, rule.minute);
          if (at.getTime() > after.getTime()) found = at;
        }
        day = addDhakaDays(day, 1);
      }
    }
  }
  return found && withinEnd(found, input.end_at) ? found : null;
}
