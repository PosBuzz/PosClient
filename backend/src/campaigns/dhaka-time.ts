/**
 * Dhaka calendar and clock helpers for campaigns (PLAN section 23.1: every schedule is in the Asia/Dhaka time zone).
 * Bangladesh has had no daylight saving since 2010, so Dhaka is a fixed UTC+6 and plain arithmetic is enough.
 */
const DHAKA_OFFSET_MS = 6 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export interface DhakaParts {
  year: number;
  /** 1 to 12 */
  month: number;
  day: number;
  /** 0 (Sunday) to 6 */
  weekday: number;
  /** Minutes after midnight, Dhaka */
  minute: number;
}

export function dhakaParts(at: Date): DhakaParts {
  const shifted = new Date(at.getTime() + DHAKA_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/** The instant of `minute` after midnight Dhaka on the given Dhaka calendar day */
export function dhakaInstant(
  year: number,
  month: number,
  day: number,
  minute = 0,
): Date {
  return new Date(Date.UTC(year, month - 1, day, 0, minute) - DHAKA_OFFSET_MS);
}

/** The Dhaka calendar day of an instant as `YYYY-MM-DD` */
export function dhakaDay(at: Date): string {
  const p = dhakaParts(at);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Midnight (Dhaka) that starts the Dhaka day of `at` */
export function dhakaStartOfDay(at: Date): Date {
  const p = dhakaParts(at);
  return dhakaInstant(p.year, p.month, p.day);
}

export function addDhakaDays(at: Date, days: number): Date {
  return new Date(dhakaStartOfDay(at).getTime() + days * DAY_MS);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Whole Dhaka calendar days from `from` to `to` (negative when `to` is earlier) */
export function dhakaDaysBetween(from: Date, to: Date): number {
  return Math.round(
    (dhakaStartOfDay(to).getTime() - dhakaStartOfDay(from).getTime()) / DAY_MS,
  );
}

/** True when `minute` falls in the quiet window; the window may wrap midnight (22:00 to 08:00) */
export function insideWindow(
  minute: number,
  start: number | null,
  end: number | null,
): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

/** When a quiet window that holds `at` next ends (the instant it opens up again) */
export function windowEnd(at: Date, end: number): Date {
  const p = dhakaParts(at);
  const today = dhakaInstant(p.year, p.month, p.day, end);
  return today.getTime() > at.getTime()
    ? today
    : new Date(today.getTime() + DAY_MS);
}
