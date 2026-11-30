import { nextRunAt, validateRecurrence } from './campaign-schedule';
import {
  addDhakaDays,
  dhakaDay,
  dhakaDaysBetween,
  dhakaInstant,
  dhakaParts,
  insideWindow,
  windowEnd,
} from './dhaka-time';

// Dhaka is UTC+6: 11:00 Dhaka is 05:00 UTC
const at = (iso: string) => new Date(iso);
const none = {
  start_at: null,
  end_at: null,
  send_minute: null,
  recurrence: null,
};

describe('Dhaka time helpers', () => {
  it('[BE-CAMP-001] a late-evening UTC instant is already the next Dhaka day', () => {
    expect(dhakaDay(at('2026-12-01T19:00:00Z'))).toBe('2026-12-02');
    expect(dhakaDay(at('2026-12-01T17:59:00Z'))).toBe('2026-12-01');
    expect(dhakaParts(at('2026-12-01T19:30:00Z')).minute).toBe(90);
  });

  it('[BE-CAMP-002] dhakaInstant and dhakaParts are inverse; days between counts calendar days, not 24-hour spans', () => {
    const instant = dhakaInstant(2026, 3, 5, 11 * 60 + 30);
    expect(instant.toISOString()).toBe('2026-03-05T05:30:00.000Z');
    expect(dhakaParts(instant)).toMatchObject({
      year: 2026,
      month: 3,
      day: 5,
      minute: 690,
    });
    expect(
      dhakaDaysBetween(at('2026-12-01T17:00:00Z'), at('2026-12-01T19:00:00Z')),
    ).toBe(1);
    expect(addDhakaDays(at('2026-12-01T10:00:00Z'), 1).toISOString()).toBe(
      '2026-12-01T18:00:00.000Z',
    );
  });

  it('[BE-CAMP-003] a quiet window may wrap midnight and ends at the next opening', () => {
    expect(insideWindow(23 * 60, 22 * 60, 8 * 60)).toBe(true);
    expect(insideWindow(7 * 60, 22 * 60, 8 * 60)).toBe(true);
    expect(insideWindow(12 * 60, 22 * 60, 8 * 60)).toBe(false);
    expect(insideWindow(600, null, null)).toBe(false);
    expect(insideWindow(600, 600, 600)).toBe(false);
    // 23:00 Dhaka (17:00Z): the window ends at 08:00 Dhaka the next day (02:00Z)
    expect(windowEnd(at('2026-12-01T17:00:00Z'), 8 * 60).toISOString()).toBe(
      '2026-12-02T02:00:00.000Z',
    );
    // 07:00 Dhaka: ends the same morning
    expect(windowEnd(at('2026-12-01T01:00:00Z'), 8 * 60).toISOString()).toBe(
      '2026-12-01T02:00:00.000Z',
    );
  });
});

describe('nextRunAt', () => {
  it('[BE-CAMP-010] a one-time campaign has no rule: the caller sets its time', () => {
    expect(nextRunAt({ ...none, kind: 'ONE_TIME' }, new Date())).toBeNull();
  });

  it('[BE-CAMP-011] a period sends at its time each Dhaka day, today if it has not passed, from the start day, until the end day inclusive', () => {
    const period = {
      ...none,
      kind: 'PERIOD' as const,
      start_at: dhakaInstant(2026, 3, 1),
      end_at: dhakaInstant(2026, 3, 10),
      send_minute: 11 * 60,
    };
    // Before the period: its first day at 11:00
    expect(nextRunAt(period, at('2026-02-20T00:00:00Z'))?.toISOString()).toBe(
      '2026-03-01T05:00:00.000Z',
    );
    // 10:00 Dhaka on day 3: still today
    expect(nextRunAt(period, at('2026-03-03T04:00:00Z'))?.toISOString()).toBe(
      '2026-03-03T05:00:00.000Z',
    );
    // 12:00 Dhaka on day 3: tomorrow
    expect(nextRunAt(period, at('2026-03-03T06:00:00Z'))?.toISOString()).toBe(
      '2026-03-04T05:00:00.000Z',
    );
    // the last day is included, the day after is over
    expect(nextRunAt(period, at('2026-03-09T06:00:00Z'))?.toISOString()).toBe(
      '2026-03-10T05:00:00.000Z',
    );
    expect(nextRunAt(period, at('2026-03-10T06:00:00Z'))).toBeNull();
  });

  it('[BE-CAMP-012] weekly runs only on the chosen weekdays; monthly clamps day 31 to the last day of a short month', () => {
    const weekly = {
      ...none,
      kind: 'RECURRING' as const,
      recurrence: { frequency: 'WEEKLY' as const, minute: 600, weekdays: [5] },
    };
    // 2026-12-01 is a Tuesday; the next Friday is the 4th, 10:00 Dhaka = 04:00Z
    expect(nextRunAt(weekly, at('2026-12-01T10:00:00Z'))?.toISOString()).toBe(
      '2026-12-04T04:00:00.000Z',
    );
    // Friday 10:00 exactly: strictly after, so the following Friday
    expect(nextRunAt(weekly, at('2026-12-04T04:00:00Z'))?.toISOString()).toBe(
      '2026-12-11T04:00:00.000Z',
    );
    const monthly = {
      ...none,
      kind: 'RECURRING' as const,
      recurrence: {
        frequency: 'MONTHLY' as const,
        minute: 0,
        day_of_month: 31,
      },
    };
    expect(nextRunAt(monthly, at('2026-02-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-02-27T18:00:00.000Z',
    );
    expect(nextRunAt(monthly, at('2026-02-28T00:00:00Z'))?.toISOString()).toBe(
      '2026-03-30T18:00:00.000Z',
    );
  });

  it('[BE-CAMP-013] daily recurring respects the end day, and a start day in the future delays the first run', () => {
    const daily = {
      ...none,
      kind: 'RECURRING' as const,
      start_at: dhakaInstant(2026, 5, 10),
      end_at: dhakaInstant(2026, 5, 11),
      recurrence: { frequency: 'DAILY' as const, minute: 540 },
    };
    expect(nextRunAt(daily, at('2026-05-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-05-10T03:00:00.000Z',
    );
    expect(nextRunAt(daily, at('2026-05-11T04:00:00Z'))).toBeNull();
  });

  it('[BE-CAMP-014] a cron rule is read in Dhaka time (and not before the start day)', () => {
    const cron = {
      ...none,
      kind: 'RECURRING' as const,
      recurrence: { frequency: 'CRON' as const, cron: '0 10 * * 5' },
    };
    expect(nextRunAt(cron, at('2026-12-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-12-04T04:00:00.000Z',
    );
    const later = { ...cron, start_at: dhakaInstant(2027, 1, 1) };
    expect(nextRunAt(later, at('2026-12-01T00:00:00Z'))?.toISOString()).toBe(
      '2027-01-01T04:00:00.000Z',
    );
  });

  it('[BE-CAMP-015] missed days are not replayed: the next run is always after the given moment', () => {
    const daily = {
      ...none,
      kind: 'RECURRING' as const,
      recurrence: { frequency: 'DAILY' as const, minute: 600 },
    };
    const next = nextRunAt(daily, at('2026-12-10T09:00:00Z'));
    expect(next?.toISOString()).toBe('2026-12-11T04:00:00.000Z');
  });
});

describe('validateRecurrence', () => {
  it('[BE-CAMP-016] accepts good rules and names each mistake', () => {
    expect(validateRecurrence({ frequency: 'DAILY', minute: 600 })).toEqual([]);
    expect(
      validateRecurrence({
        frequency: 'WEEKLY',
        minute: 600,
        weekdays: [1, 3],
      }),
    ).toEqual([]);
    expect(
      validateRecurrence({ frequency: 'MONTHLY', minute: 0, day_of_month: 15 }),
    ).toEqual([]);
    expect(
      validateRecurrence({ frequency: 'CRON', cron: '30 9 * * 1-5' }),
    ).toEqual([]);
    expect(validateRecurrence(null)).toEqual(['Choose how it repeats.']);
    expect(validateRecurrence({ frequency: 'DAILY', minute: 1440 })).toEqual([
      'Choose the time of day.',
    ]);
    expect(
      validateRecurrence({ frequency: 'WEEKLY', minute: 0, weekdays: [] }),
    ).toEqual(['Choose at least one day of the week.']);
    expect(
      validateRecurrence({ frequency: 'WEEKLY', minute: 0, weekdays: [7] }),
    ).toEqual(['Choose at least one day of the week.']);
    expect(
      validateRecurrence({ frequency: 'MONTHLY', minute: 0, day_of_month: 32 }),
    ).toEqual(['Choose the day of the month (1 to 31).']);
    expect(validateRecurrence({ frequency: 'CRON', cron: 'nonsense' })).toEqual(
      ['A cron expression has five fields.'],
    );
    expect(
      validateRecurrence({ frequency: 'CRON', cron: '99 * * * *' }),
    ).toEqual(['That cron expression is not valid.']);
    expect(
      validateRecurrence({ frequency: 'CRON', cron: '*/5 * * * *' }),
    ).toEqual(['A cron rule may run at most once an hour.']);
    expect(validateRecurrence({ frequency: 'YEARLY' })).toEqual([
      'Choose daily, weekly, monthly or cron.',
    ]);
  });
});
