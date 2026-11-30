import { parseSegmentFilter, segmentConditions } from './segment-filter';
import {
  insideAutomationWindow,
  isTransactionalTrigger,
  occurrenceKey,
  parseTriggerParams,
  TRIGGER_LABELS,
} from './automation-rules';

describe('segment filter', () => {
  it('[BE-CAMP-050] a good rules filter is kept; lists are de-duplicated; empty rules are allowed (everyone)', () => {
    const { filter, problems } = parseSegmentFilter({
      mode: 'FILTER',
      min_spent: 5000,
      last_purchase_days_min: 30,
      category_ids: [2, 2, 3],
      has_due: false,
      created_from: '2026-01-01',
      birthday_month: 12,
    });
    expect(problems).toEqual([]);
    expect(filter).toEqual({
      mode: 'FILTER',
      min_spent: 5000,
      last_purchase_days_min: 30,
      category_ids: [2, 3],
      has_due: false,
      created_from: '2026-01-01',
      birthday_month: 12,
    });
    expect(parseSegmentFilter({}).filter).toEqual({ mode: 'FILTER' });
  });

  it('[BE-CAMP-051] unknown fields, bad numbers, inverted ranges and "never bought" with purchase rules are refused with a reason', () => {
    const cases: [unknown, string][] = [
      [null, 'The audience rules are missing.'],
      [{ sql: '1=1' }, '"sql" is not a rule you can use.'],
      [{ min_spent: -1 }, 'min_spent must be a number from 0 up.'],
      [{ min_spent: '5' }, 'min_spent must be a number from 0 up.'],
      [{ min_orders: 5, max_orders: 2 }, 'min_orders is more than max_orders.'],
      [
        { last_purchase_days_min: 30, last_purchase_days_max: 10 },
        'last_purchase_days_min is more than last_purchase_days_max.',
      ],
      [{ category_ids: [0] }, 'category_ids must be a list of up to 200 ids.'],
      [{ has_email: 'yes' }, 'has_email must be yes or no.'],
      [{ created_from: '2026-13-45' }, 'created_from must be a date.'],
      [
        { created_from: '2026-05-02', created_to: '2026-05-01' },
        'created_from is after created_to.',
      ],
      [{ birthday_month: 13 }, 'birthday_month must be 1 to 12.'],
      [{ mode: 'SQL' }, 'Choose a rules audience or a list of numbers.'],
      [
        { never_purchased: true, min_spent: 10 },
        '"Never bought" cannot go with rules about what they bought.',
      ],
    ];
    for (const [input, message] of cases) {
      const result = parseSegmentFilter(input);
      expect(result.filter).toBeNull();
      expect(result.problems).toContain(message);
    }
  });

  it('[BE-CAMP-052] a pasted list needs the consent box and valid Bangladeshi mobiles; numbers are normalised and de-duplicated', () => {
    const ok = parseSegmentFilter({
      mode: 'LIST',
      consent: true,
      phones: ['01712345678', '8801712345678', '+8801812345678'],
    });
    expect(ok.problems).toEqual([]);
    expect(ok.filter).toEqual({
      mode: 'LIST',
      consent: true,
      phones: ['8801712345678', '8801812345678'],
    });
    expect(
      parseSegmentFilter({ mode: 'LIST', phones: ['01712345678'] }).problems,
    ).toContain(
      'Confirm that the people on this list agreed to receive your messages.',
    );
    const bad = parseSegmentFilter({
      mode: 'LIST',
      consent: true,
      phones: ['12345', '01712345678'],
    });
    expect(bad.filter).toBeNull();
    expect(bad.problems).toContain(
      '1 number(s) are not Bangladeshi mobile numbers.',
    );
    expect(
      parseSegmentFilter({ mode: 'LIST', consent: true, phones: [] }).problems,
    ).toContain('Add at least one valid mobile number.');
  });

  it('[BE-CAMP-053] every rule becomes one SQL condition with bound values, never text pasted into the query', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const { filter } = parseSegmentFilter({
      customer_types: ["x'; DROP TABLE customers;--"],
      min_spent: 100,
      category_ids: [1],
      brand_ids: [2],
      has_due: true,
      ordered_online: false,
      branch_ids: [4],
      last_purchase_days_min: 10,
    });
    const conditions = segmentConditions(filter!, now);
    expect(conditions).toHaveLength(8);
    for (const condition of conditions) {
      expect(condition.sql).not.toContain('DROP TABLE');
      expect(condition.sql).not.toContain("x'");
    }
    expect(conditions.flatMap((c) => c.values)).toContainEqual([
      "x'; DROP TABLE customers;--",
    ]);
    expect(segmentConditions({ mode: 'FILTER' }, now)).toEqual([]);
  });
});

describe('automation rules', () => {
  it('[BE-CAMP-060] each trigger checks its own settings and drops the others', () => {
    expect(parseTriggerParams('AFTER_SALE', { days: 9 }).params).toEqual({});
    expect(
      parseTriggerParams('DAYS_SINCE_LAST_PURCHASE', { days: 30, junk: 1 })
        .params,
    ).toEqual({ days: 30 });
    expect(
      parseTriggerParams('DAYS_SINCE_LAST_PURCHASE', { days: 0 }).problems,
    ).toEqual(['Choose the number of days (1 to 730).']);
    expect(parseTriggerParams('DUE_REMINDER', {}).problems).toHaveLength(1);
    expect(parseTriggerParams('BIRTHDAY', {}).params).toEqual({
      before_days: 0,
    });
    expect(parseTriggerParams('BIRTHDAY', { before_days: 3 }).params).toEqual({
      before_days: 3,
    });
    expect(
      parseTriggerParams('BIRTHDAY', { before_days: 31 }).problems,
    ).toHaveLength(1);
    expect(
      parseTriggerParams('POINTS_REACHED', { points: 500 }).params,
    ).toEqual({ points: 500 });
    expect(
      parseTriggerParams('POINTS_REACHED', { points: 0 }).problems,
    ).toHaveLength(1);
    expect(
      parseTriggerParams('ORDER_STATUS', { to_status: 'DELIVERED' }).params,
    ).toEqual({ to_status: 'DELIVERED' });
    expect(
      parseTriggerParams('ORDER_STATUS', { to_status: 'PENDING' }).problems,
    ).toHaveLength(1);
    expect(Object.keys(TRIGGER_LABELS)).toHaveLength(7);
  });

  it('[BE-CAMP-061] only the due reminder and the order status go on the transactional route', () => {
    expect(isTransactionalTrigger('DUE_REMINDER')).toBe(true);
    expect(isTransactionalTrigger('ORDER_STATUS')).toBe(true);
    for (const trigger of [
      'AFTER_SALE',
      'DAYS_SINCE_LAST_PURCHASE',
      'DAYS_AFTER_FIRST_PURCHASE',
      'BIRTHDAY',
      'POINTS_REACHED',
    ] as const) {
      expect(isTransactionalTrigger(trigger)).toBe(false);
    }
  });

  it('[BE-CAMP-062] firing keys differ per occurrence and the automation window is inclusive', () => {
    expect(occurrenceKey.sale(5)).toBe('sale:5');
    expect(occurrenceKey.order(5, 'DELIVERED')).not.toBe(
      occurrenceKey.order(5, 'CONFIRMED'),
    );
    expect(occurrenceKey.birthday(2026)).not.toBe(occurrenceKey.birthday(2027));
    expect(occurrenceKey.points(0)).not.toBe(occurrenceKey.points(1));
    expect(
      insideAutomationWindow('2026-03-10', '2026-03-10', '2026-03-20'),
    ).toBe(true);
    expect(
      insideAutomationWindow('2026-03-20', '2026-03-10', '2026-03-20'),
    ).toBe(true);
    expect(
      insideAutomationWindow('2026-03-21', '2026-03-10', '2026-03-20'),
    ).toBe(false);
    expect(insideAutomationWindow('2026-03-09', '2026-03-10', null)).toBe(
      false,
    );
    expect(insideAutomationWindow('2030-01-01', null, null)).toBe(true);
  });
});
