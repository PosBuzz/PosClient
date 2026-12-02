import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SmsService } from '../../src/sms/sms.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { AutomationEngineService } from '../../src/campaigns/automation-engine.service';
import { PromoCodeService } from '../../src/campaigns/promo-code.service';
import { AutomationService } from '../../src/campaigns/automation.service';
import { CampaignReportService } from '../../src/campaigns/campaign-report.service';
import { CampaignSettingsService } from '../../src/campaigns/campaign-settings.service';
import { dhakaParts } from '../../src/campaigns/dhaka-time';
import { createPromotion, createTenant } from '../factories';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { saleDto as domainSaleDto } from '../helpers/domain';

const DAY = 86_400_000;
/** What a role that may switch automations on and off holds (the controller passes the caller's permissions) */
const SEND = ['campaigns.send', 'campaigns.send_email'];
const BANGLA = 'ধন্যবাদ {customer_name}';

describe('automations: events, daily scan, delayed sending, promo codes on sales (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let automations: AutomationService;
  let engine: AutomationEngineService;
  let reports: CampaignReportService;
  let settings: CampaignSettingsService;
  let credit: SmsCreditService;
  let smsService: SmsService;
  let codes: PromoCodeService;
  let sales: SalesService;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, sms]] });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    boot = { app: context.app, get };
    automations = get(AutomationService);
    engine = get(AutomationEngineService);
    reports = get(CampaignReportService);
    settings = get(CampaignSettingsService);
    credit = get(SmsCreditService);
    smsService = get(SmsService);
    sales = get(SalesService);
    codes = get(PromoCodeService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    sms.reset();
    c = await campaignWorld(db, boot);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
    expect(await credit.verifyLedger()).toEqual([]);
    await c.w.check();
  });

  const other = () => createTenant(db);
  const make = (over: Record<string, unknown> = {}) =>
    automations.create(c.shop, c.manager.id, {
      name: `Auto ${Math.random()}`,
      trigger: 'AFTER_SALE',
      body: BANGLA,
      ...over,
    } as never);
  const live = async (over: Record<string, unknown> = {}) => {
    const row = await make(over);
    await automations.activate(c.shop, row.id, SEND);
    return row;
  };
  /** A sale for the customer, `daysAgo` days back */
  async function saleFor(
    customerId: number,
    daysAgo = 0,
    extra: Record<string, unknown> = {},
    pay: 'full' | null = 'full',
  ) {
    const variant = await c.w.stock({
      price: 500,
      batches: [{ qty: 20, cost: 100 }],
    });
    const sale = await c.w.sell(
      [{ variant, qty: 1 }],
      { customer_id: customerId, ...extra },
      pay,
    );
    if (daysAgo) {
      await db.sale.update({
        where: { id: sale.id },
        data: { sale_date: new Date(Date.now() - daysAgo * DAY) },
      });
    }
    return sale;
  }
  const occurrences = (automationId: number) =>
    db.automationOccurrence.findMany({
      where: { automation_id: automationId },
      orderBy: { id: 'asc' },
    });

  // ----------------------------------------------------------------- CRUD

  it('[BE-CAMP-300] {AutomationService.create} {AutomationService.get} {AutomationService.list} {AutomationService.update} {AutomationService.remove} (happy-path) an automation is drafted, read, listed with its counts, edited and deleted', async () => {
    const made = await make({
      trigger: 'DAYS_SINCE_LAST_PURCHASE',
      params: { days: 30, junk: 1 },
      delay_minutes: 60,
    });
    expect(made).toMatchObject({
      status: 'DRAFT',
      params: { days: 30 },
      delay_minutes: 60,
    });
    expect((await automations.get(c.shop, made.id)).name).toBe(made.name);
    expect((await automations.list(c.shop))[0]).toMatchObject({
      id: made.id,
      occurrences: {},
    });
    const edited = await automations.update(c.shop, made.id, {
      params: { days: 45 },
      body: 'নতুন',
    });
    expect(edited).toMatchObject({ params: { days: 45 }, body: 'নতুন' });
    await automations.remove(c.shop, made.id);
    expect(await automations.list(c.shop)).toEqual([]);
  });

  it('[BE-CAMP-301] {AutomationService.create} {AutomationService.update} {AutomationService.remove} {AutomationService.get} (failure) bad settings, offers on a transactional message, duplicate names, an active automation and unknown ids are refused', async () => {
    await expect(
      make({ trigger: 'DAYS_SINCE_LAST_PURCHASE', params: {} }),
    ).rejects.toThrow('number of days');
    await expect(
      make({ trigger: 'ORDER_STATUS', params: { to_status: 'PENDING' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(make({ delay_minutes: -1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      make({
        window_start: new Date('2026-05-02'),
        window_end: new Date('2026-05-01'),
      }),
    ).rejects.toThrow('last day is before');
    await expect(make({ body: '{bad}' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const promo = await createPromotion(db, c.w.tenant);
    await expect(
      make({
        trigger: 'DUE_REMINDER',
        params: { days: 3 },
        promotion_id: promo.id,
        unique_codes: true,
        body: 'Due {coupon_code}',
      }),
    ).rejects.toThrow('cannot carry an offer');
    await expect(
      make({
        trigger: 'ORDER_STATUS',
        params: { to_status: 'DELIVERED' },
        offer_url: 'https://shop.example/',
      }),
    ).rejects.toThrow('cannot carry an offer');
    await expect(make({ template_id: 999999 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(make({ segment_id: 999999 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(make({ promotion_id: 999999 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const one = await make({ name: 'One' });
    await expect(make({ name: 'One' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    const two = await make({ name: 'Two' });
    await expect(
      automations.update(c.shop, two.id, { name: 'One' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await automations.activate(c.shop, one.id, SEND);
    await expect(
      automations.update(c.shop, one.id, { body: 'x' }),
    ).rejects.toThrow('Pause the automation before editing');
    await expect(automations.remove(c.shop, one.id)).rejects.toThrow(
      'Pause the automation before deleting',
    );
    await expect(automations.get(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('[BE-CAMP-302] {AutomationService.get} {AutomationService.update} {AutomationService.remove} {AutomationService.activate} {AutomationService.pause} {AutomationService.occurrences} {AutomationService.list} (cross-tenant) (failure) another shop’s automation is invisible', async () => {
    const theirs = await other();
    const row = await db.automation.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'T',
        trigger: 'AFTER_SALE',
        body: 'x',
        params: {},
      },
    });
    await expect(automations.get(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      automations.update(c.shop, row.id, { body: 'y' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(automations.remove(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      automations.activate(c.shop, row.id, SEND),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      automations.pause(c.shop, row.id, SEND),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      automations.occurrences(c.shop, row.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await automations.list(c.shop)).toEqual([]);
  });

  it('[BE-CAMP-303] {AutomationService.activate} {AutomationService.pause} (happy-path) an automation is switched on and off', async () => {
    const row = await make();
    expect((await automations.activate(c.shop, row.id, SEND)).status).toBe(
      'ACTIVE',
    );
    expect((await automations.pause(c.shop, row.id, SEND)).status).toBe(
      'PAUSED',
    );
  });

  it('[BE-CAMP-304] {AutomationService.activate} (failure) a plan without SMS or no provider cannot switch an automation on', async () => {
    const row = await make();
    jest.spyOn(smsService, 'isConfigured').mockReturnValue(false);
    await expect(automations.activate(c.shop, row.id, SEND)).rejects.toThrow(
      'not available right now',
    );
    jest.restoreAllMocks();
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.sms' },
    });
    await context.app
      .get(
        (await import('../../src/common/features/feature-cache')).FEATURE_CACHE,
        { strict: false },
      )
      .clear();
    try {
      await expect(
        automations.activate(c.shop, row.id, SEND),
      ).rejects.toBeInstanceOf(ForbiddenException);
    } finally {
      await db.planFeature.create({
        data: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.sms' },
      });
      await context.app
        .get(
          (await import('../../src/common/features/feature-cache'))
            .FEATURE_CACHE,
          { strict: false },
        )
        .clear();
    }
  });

  // ----------------------------------------------------------------- events

  it('[BE-CAMP-310] {AutomationEngineService.onEvent} {AutomationEngineService.processDue} (happy-path) a sale queues one message for its customer after the delay; the same event twice adds nothing', async () => {
    const customer = await c.customer({ name: 'Rima' });
    await c.topUp(10_000);
    const row = await live({ delay_minutes: 120 });
    const sale = await saleFor(customer.id);
    const now = new Date();
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id }, now),
    ).toEqual({ queued: 1 });
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id }, now),
    ).toEqual({ queued: 0 });
    const [occurrence] = await occurrences(row.id);
    expect(occurrence).toMatchObject({
      occurrence_key: `sale:${sale.id}`,
      status: 'PENDING',
      customer_id: customer.id,
    });
    expect(occurrence.due_at.getTime()).toBe(now.getTime() + 120 * 60_000);
    expect(await engine.processDue(now)).toEqual({
      sent: 0,
      skipped: 0,
      deferred: 0,
    });
    expect(
      await engine.processDue(new Date(now.getTime() + 121 * 60_000)),
    ).toEqual({ sent: 1, skipped: 0, deferred: 0 });
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]).toMatchObject({
      to: `88${customer.phone}`,
      transactionType: 'P',
      message: 'ধন্যবাদ Rima',
    });
    expect((await occurrences(row.id))[0]).toMatchObject({
      status: 'DONE',
      sms_message_id: expect.anything(),
    });
    expect(
      await engine.processDue(new Date(now.getTime() + 122 * 60_000)),
    ).toEqual({ sent: 0, skipped: 0, deferred: 0 });
  });

  it('[BE-CAMP-311] {AutomationEngineService.onEvent} (happy-path) only the matching order status, automations that are on and inside their dates, and sales with a customer queue anything', async () => {
    const customer = await c.customer();
    await live({
      trigger: 'ORDER_STATUS',
      params: { to_status: 'DELIVERED' },
      body: 'আপনার অর্ডার {customer_name}',
    });
    await make({ name: 'Off', trigger: 'AFTER_SALE' });
    const past = await live({
      name: 'Past',
      window_start: new Date('2020-01-01'),
      window_end: new Date('2020-02-01'),
    });
    const sale = await saleFor(customer.id);
    expect(
      await engine.onEvent(c.shop, 'online_order.status_changed', {
        sale_id: sale.id,
        to_status: 'CONFIRMED',
      }),
    ).toEqual({ queued: 0 });
    expect(
      await engine.onEvent(c.shop, 'online_order.status_changed', {
        sale_id: sale.id,
        to_status: 'DELIVERED',
      }),
    ).toEqual({ queued: 1 });
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id }),
    ).toEqual({ queued: 0 });
    expect(await occurrences(past.id)).toEqual([]);
    expect(
      await engine.onEvent(c.shop, 'customer.created', { customer_id: 1 }),
    ).toEqual({ queued: 0 });
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: 'x' }),
    ).toEqual({ queued: 0 });
    const walkIn = await c.w.sell([
      {
        variant: await c.w.stock({
          price: 50,
          batches: [{ qty: 5, cost: 10 }],
        }),
        qty: 1,
      },
    ]);
    await live({ name: 'Another', trigger: 'AFTER_SALE' });
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: walkIn.id }),
    ).toEqual({ queued: 0 });
  });

  it('[BE-CAMP-312] {AutomationEngineService.onEvent} (cross-tenant) another shop’s sale queues nothing for this shop’s automations', async () => {
    await live();
    const theirs = await other();
    const customer = await db.customer.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'X',
        phone: '01788888888',
        customer_type: 'regular',
      },
    });
    const sale = await db.sale.create({
      data: {
        sale_number: 'T-1',
        consumer_id: theirs.consumer.id,
        branch_id: theirs.branches[0].id,
        customer_id: customer.id,
        subtotal: 1,
        total_amount: 1,
        payment_status: 'due',
      },
    });
    expect(
      await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id }),
    ).toEqual({ queued: 0 });
    expect(await db.automationOccurrence.count()).toBe(0);
  });

  // -------------------------------------------------------------- processDue

  it('[BE-CAMP-313] {AutomationEngineService.processDue} (happy-path) the order-status and due messages go on the transactional route, and stop at zero balance with a reason', async () => {
    const customer = await c.customer();
    const row = await live({
      trigger: 'ORDER_STATUS',
      params: { to_status: 'DELIVERED' },
      body: 'Order delivered',
    });
    const sale = await saleFor(customer.id);
    await engine.onEvent(c.shop, 'online_order.status_changed', {
      sale_id: sale.id,
      to_status: 'DELIVERED',
    });
    expect(await engine.processDue()).toEqual({
      sent: 0,
      skipped: 1,
      deferred: 0,
    });
    expect((await occurrences(row.id))[0]).toMatchObject({
      status: 'SKIPPED',
      detail: 'Not sent: no balance',
    });
    expect(sms.sent).toHaveLength(0);
    await c.topUp(10_000);
    const sale2 = await saleFor(customer.id);
    await engine.onEvent(c.shop, 'online_order.status_changed', {
      sale_id: sale2.id,
      to_status: 'DELIVERED',
    });
    await engine.processDue();
    expect(sms.sent[0].transactionType).toBe('T');
  });

  it('[BE-CAMP-314] {AutomationEngineService.processDue} (happy-path) an opted-out customer, one at the weekly limit, one outside the audience and one with a bad number are skipped with a reason; an automation switched off sends nothing', async () => {
    await c.topUp(10_000);
    const optOut = await c.customer();
    await db.smsOptOut.create({
      data: {
        consumer_id: c.shop,
        phone: `88${optOut.phone}`,
        source: 'MANUAL',
      },
    });
    const capped = await c.customer();
    for (const k of ['a', 'b']) {
      await smsService.send({
        consumerId: c.shop,
        to: capped.phone,
        body: 'promo',
        type: 'P',
        idempotencyKey: `pre:${k}`,
      });
    }
    const outside = await c.customer();
    const segment = await db.segment.create({
      data: {
        consumer_id: c.shop,
        name: 'Big',
        filter: { mode: 'FILTER', min_spent: 100000 },
      },
    });
    const row = await live({ segment_id: segment.id });
    const row2 = await live({ name: 'Open' });
    const bad = await c.customer({ phone: '12345' });
    const before = sms.sent.length;
    for (const person of [optOut, capped, outside, bad]) {
      const sale = await saleFor(person.id);
      await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id });
    }
    await engine.processDue();
    const reasons = Object.fromEntries(
      (await occurrences(row2.id)).map((o) => [o.customer_id, o.detail]),
    );
    expect(reasons[optOut.id]).toBe('Not sent: the customer opted out');
    expect(reasons[capped.id]).toBe('Not sent: weekly limit reached');
    expect(reasons[bad.id]).toBe('The customer has no valid mobile number');
    expect(
      (await occurrences(row.id)).find((o) => o.customer_id === outside.id)
        ?.detail,
    ).toBe('The customer is not in the audience');
    expect(sms.sent.length - before).toBe(1);
    await automations.pause(c.shop, row2.id, SEND);
    const again = await saleFor(outside.id);
    await engine.onEvent(c.shop, 'sale.created', { sale_id: again.id });
    await db.automationOccurrence.updateMany({
      where: { automation_id: row2.id },
      data: { status: 'PENDING', processed_at: null },
    });
    await engine.processDue();
    expect(
      (await occurrences(row2.id)).every(
        (o) => o.detail === 'The automation is off',
      ),
    ).toBe(true);
  });

  it('[BE-CAMP-315] {AutomationEngineService.processDue} (happy-path) promotional messages wait out the shop’s quiet hours; a switched-off platform puts them back for later', async () => {
    const customer = await c.customer();
    await c.topUp(10_000);
    const row = await live();
    const sale = await saleFor(customer.id);
    await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id });
    const minute = dhakaParts(new Date()).minute;
    await settings.update(c.shop, {
      quiet_start_minute: (minute + 1439) % 1440,
      quiet_end_minute: (minute + 60) % 1440,
    });
    expect(await engine.processDue()).toEqual({
      sent: 0,
      skipped: 0,
      deferred: 1,
    });
    const [waiting] = await occurrences(row.id);
    expect(waiting.status).toBe('PENDING');
    expect(waiting.due_at.getTime()).toBeGreaterThan(Date.now());
    expect(sms.sent).toHaveLength(0);
    await settings.update(c.shop, {
      quiet_start_minute: null,
      quiet_end_minute: null,
    });
    await db.automationOccurrence.update({
      where: { id: waiting.id },
      data: { due_at: new Date(Date.now() - 1000) },
    });
    await db.smsPlatformControl.update({
      where: { id: 1 },
      data: { promotional_paused: true },
    });
    expect(await engine.processDue()).toEqual({
      sent: 0,
      skipped: 0,
      deferred: 1,
    });
    expect((await occurrences(row.id))[0].status).toBe('PENDING');
    await db.smsPlatformControl.update({
      where: { id: 1 },
      data: { promotional_paused: false },
    });
    await db.automationOccurrence.update({
      where: { id: waiting.id },
      data: { due_at: new Date(Date.now() - 1000), processed_at: null },
    });
    expect(await engine.processDue()).toEqual({
      sent: 1,
      skipped: 0,
      deferred: 0,
    });
  });

  it('[BE-CAMP-316] {AutomationEngineService.processDue} (cross-tenant) two workers never take the same occurrence', async () => {
    const customer = await c.customer();
    await c.topUp(10_000);
    await live();
    const sale = await saleFor(customer.id);
    await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id });
    const [one, two] = await Promise.all([
      engine.processDue(),
      engine.processDue(),
    ]);
    expect(one.sent + two.sent).toBe(1);
    expect(sms.sent).toHaveLength(1);
  });

  // -------------------------------------------------------------- daily scan

  it('[BE-CAMP-320] {AutomationEngineService.scan} (happy-path) win-back finds customers whose last purchase was N days ago, once per inactivity period', async () => {
    const lapsed = await c.customer();
    const recent = await c.customer();
    const ancient = await c.customer();
    await saleFor(lapsed.id, 31);
    await saleFor(recent.id, 5);
    await saleFor(ancient.id, 200);
    const row = await live({
      trigger: 'DAYS_SINCE_LAST_PURCHASE',
      params: { days: 30 },
    });
    expect(await engine.scan(c.shop)).toEqual({ queued: 1 });
    expect(await engine.scan(c.shop)).toEqual({ queued: 0 });
    const [found] = await occurrences(row.id);
    expect(found.customer_id).toBe(lapsed.id);
    expect(found.occurrence_key).toMatch(/^inactive:\d{4}-\d{2}-\d{2}$/);
    // They come back and lapse again later: a new period, a new message
    await saleFor(lapsed.id, 31);
    expect((await engine.scan(c.shop)).queued).toBe(0);
  });

  it('[BE-CAMP-321] {AutomationEngineService.scan} (happy-path) welcome, birthday, points and due-reminder triggers each find their customers', async () => {
    const today = dhakaParts(new Date());
    const welcome = await c.customer();
    await saleFor(welcome.id, 3);
    const birthday = await c.customer({
      birthday: new Date(Date.UTC(1990, today.month - 1, today.day)),
    });
    await c.customer({
      birthday: new Date(Date.UTC(1990, today.month % 12, today.day)),
    });
    const rich = await c.customer();
    await db.customerRewardsPoints.create({
      data: {
        customer_id: rich.id,
        consumer_id: c.shop,
        total_points: 600,
        last_earned_at: new Date(),
      },
    });
    const poor = await c.customer();
    await db.customerRewardsPoints.create({
      data: {
        customer_id: poor.id,
        consumer_id: c.shop,
        total_points: 100,
        last_earned_at: new Date(),
      },
    });
    const debtor = await c.customer();
    const due = await saleFor(debtor.id, 4, {}, null);
    const w = await live({
      name: 'Welcome',
      trigger: 'DAYS_AFTER_FIRST_PURCHASE',
      params: { days: 3 },
    });
    const b = await live({
      name: 'Birthday',
      trigger: 'BIRTHDAY',
      params: { before_days: 0 },
    });
    const p = await live({
      name: 'Points',
      trigger: 'POINTS_REACHED',
      params: { points: 550 },
    });
    const d = await live({
      name: 'Due',
      trigger: 'DUE_REMINDER',
      params: { days: 3 },
      body: 'বাকি {due_amount}',
    });
    await engine.scan(c.shop);
    expect((await occurrences(w.id)).map((o) => o.customer_id)).toEqual([
      welcome.id,
      debtor.id,
    ]);
    expect((await occurrences(b.id)).map((o) => o.customer_id)).toEqual([
      birthday.id,
    ]);
    expect((await occurrences(b.id))[0].occurrence_key).toBe(
      `birthday:${today.year}`,
    );
    expect((await occurrences(p.id)).map((o) => o.customer_id)).toEqual([
      rich.id,
    ]);
    expect(
      (await occurrences(d.id)).map((o) => [o.customer_id, o.occurrence_key]),
    ).toEqual([[debtor.id, `due:${due.id}`]]);
    expect(await engine.scan(c.shop)).toEqual({ queued: 0 });
  });

  it('[BE-CAMP-322] {AutomationEngineService.scan} (cross-tenant) (failure) it ignores another shop’s customers, automations that are off, and automations outside their dates or with bad numbers', async () => {
    const theirs = await other();
    const stranger = await db.customer.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'S',
        phone: '01788888888',
        customer_type: 'regular',
        birthday: new Date(),
      },
    });
    const today = dhakaParts(new Date());
    await db.customer.update({
      where: { id: stranger.id },
      data: { birthday: new Date(Date.UTC(1990, today.month - 1, today.day)) },
    });
    await c.customer({
      phone: '12345',
      birthday: new Date(Date.UTC(1990, today.month - 1, today.day)),
    });
    const off = await make({ name: 'Off', trigger: 'BIRTHDAY', params: {} });
    const outside = await live({
      name: 'Outside',
      trigger: 'BIRTHDAY',
      params: {},
      window_start: new Date('2020-01-01'),
      window_end: new Date('2020-01-31'),
    });
    const on = await live({ name: 'On', trigger: 'BIRTHDAY', params: {} });
    expect(await engine.scan(c.shop)).toEqual({ queued: 0 });
    expect(await occurrences(off.id)).toEqual([]);
    expect(await occurrences(outside.id)).toEqual([]);
    expect(await occurrences(on.id)).toEqual([]);
    expect(
      await db.automationOccurrence.count({
        where: { customer_id: stranger.id },
      }),
    ).toBe(0);
  });

  it('[BE-CAMP-323] {AutomationEngineService.scanDueShops} (happy-path) each shop is scanned once a day, after its chosen time', async () => {
    const customer = await c.customer();
    await saleFor(customer.id, 31);
    await live({ trigger: 'DAYS_SINCE_LAST_PURCHASE', params: { days: 30 } });
    const minute = dhakaParts(new Date()).minute;
    await settings.update(c.shop, {
      automation_minute: Math.min(minute + 5, 1439),
    });
    if (minute + 5 <= 1439) {
      expect(await engine.scanDueShops()).toEqual({ shops: 0, queued: 0 });
    }
    await settings.update(c.shop, { automation_minute: 0 });
    expect(await engine.scanDueShops()).toEqual({ shops: 1, queued: 1 });
    expect(await engine.scanDueShops()).toEqual({ shops: 0, queued: 0 });
    expect(
      (
        await db.campaignSettings.findUniqueOrThrow({
          where: { consumer_id: c.shop },
        })
      ).last_scan_day,
    ).not.toBeNull();
    const [one, two] = await Promise.all([
      engine.scanDueShops(new Date(Date.now() + DAY)),
      engine.scanDueShops(new Date(Date.now() + DAY)),
    ]);
    expect(one.shops + two.shops).toBe(1);
  });

  it('[BE-CAMP-324] {CampaignReportService.automation} (happy-path) the report counts what the automation sent and what came of it', async () => {
    const customer = await c.customer();
    await c.topUp(10_000);
    const promo = await createPromotion(db, c.w.tenant);
    const row = await live({
      body: 'ঈদ {coupon_code}',
      promotion_id: promo.id,
      unique_codes: true,
    });
    const sale = await saleFor(customer.id);
    await engine.onEvent(c.shop, 'sale.created', { sale_id: sale.id });
    await engine.processDue();
    const code = await db.promoCode.findFirstOrThrow({
      where: { automation_id: row.id },
    });
    const next = await saleFor(customer.id);
    await db.$transaction((tx) =>
      codes.redeem(tx, {
        consumerId: c.shop,
        code: code.code,
        saleId: next.id,
        promotionId: promo.id,
        customerId: customer.id,
        phone: `88${customer.phone}`,
        discount: 1,
      }),
    );
    expect(await reports.automation(c.shop, row.id)).toMatchObject({
      recipients: 1,
      sent: 1,
      cost_poisha: 31,
      codes_made: 1,
      codes_redeemed: 1,
      sales_attributed: 1,
    });
    const page = await automations.occurrences(c.shop, row.id, {
      status: 'DONE',
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      customer_id: customer.id,
      status: 'DONE',
    });
    expect(
      (await automations.occurrences(c.shop, row.id, { status: 'SKIPPED' }))
        .items,
    ).toEqual([]);
  });

  // ------------------------------------------------- promo code on a sale

  async function promoSale(
    promoCode: string | undefined,
    extra: Record<string, unknown> = {},
  ) {
    const variant = await c.w.stock({
      price: 100,
      batches: [{ qty: 20, cost: 10 }],
    });
    const promo = await createPromotion(db, c.w.tenant, {
      variants: [variant.id],
    });
    await db.promoCode.create({
      data: {
        consumer_id: c.shop,
        promotion_id: promo.id,
        code: 'EID20',
        max_redemptions: 1,
      },
    });
    const dto = domainSaleDto(
      c.w.tenant,
      [{ variant, qty: 2, promotionDiscount: 20 }],
      {
        applied_promotion_id: promo.id,
        ...(promoCode ? { promo_code: promoCode } : {}),
        ...extra,
      },
    );
    dto.items[0].applied_promotion_id = promo.id;
    return { dto, promo, variant };
  }

  it('[BE-CAMP-330] {SalesService.create} {SalesService.softDelete} (happy-path) a sale with a promo code uses it once; deleting the sale gives the use back', async () => {
    const { dto, promo } = await promoSale('eid20');
    const sale: any = await sales.create(dto, c.shop, c.w.tenant.adminUser.id);
    expect(sale.promotion_id).toBe(promo.id);
    expect(
      await db.promoCode.findFirstOrThrow({ where: { code: 'EID20' } }),
    ).toMatchObject({ redeemed_count: 1 });
    expect(
      await db.promoCodeRedemption.findUniqueOrThrow({
        where: { sale_id: sale.id },
      }),
    ).toMatchObject({ consumer_id: c.shop });
    await sales.softDelete(sale.id, c.shop, c.w.tenant.adminUser.id, {});
    expect(
      await db.promoCode.findFirstOrThrow({ where: { code: 'EID20' } }),
    ).toMatchObject({ redeemed_count: 0 });
    expect(await db.promoCodeRedemption.count()).toBe(0);
  });

  it('[BE-CAMP-331] {SalesService.create} (failure) a used-up code, a wrong code or a code for another offer refuses the whole sale and takes nothing', async () => {
    const { dto, variant } = await promoSale('EID20');
    await sales.create(dto, c.shop, c.w.tenant.adminUser.id);
    const again = domainSaleDto(c.w.tenant, [{ variant, qty: 1 }], {
      promo_code: 'EID20',
    });
    await expect(
      sales.create(again, c.shop, c.w.tenant.adminUser.id),
    ).rejects.toThrow();
    const wrong = domainSaleDto(c.w.tenant, [{ variant, qty: 1 }], {
      promo_code: 'NOPE',
    });
    const before = await db.sale.count({ where: { consumer_id: c.shop } });
    await expect(
      sales.create(wrong, c.shop, c.w.tenant.adminUser.id),
    ).rejects.toThrow('That code is not valid.');
    expect(await db.sale.count({ where: { consumer_id: c.shop } })).toBe(
      before,
    );
    expect(await db.promoCodeRedemption.count()).toBe(1);
  });

  it('[BE-CAMP-332] {SalesService.updateOnlineOrderStatus} (happy-path) changing an online order’s status records the event the order-status message listens to', async () => {
    const customer = await c.customer();
    const variant = await c.w.stock({
      price: 100,
      batches: [{ qty: 20, cost: 10 }],
    });
    const order: any = await sales.create(
      domainSaleDto(
        c.w.tenant,
        [{ variant, qty: 1 }],
        {
          customer_id: customer.id,
          is_online_order: true,
          online_order_status: 'PENDING',
        } as never,
        null,
      ),
      c.shop,
      c.w.tenant.adminUser.id,
    );
    await sales.updateOnlineOrderStatus(
      order.id,
      { status: 'CONFIRMED' } as never,
      c.shop,
      c.w.tenant.adminUser.id,
    );
    await sales.updateOnlineOrderStatus(
      order.id,
      { status: 'CONFIRMED' } as never,
      c.shop,
      c.w.tenant.adminUser.id,
    );
    const events = await db.outboxEvent.findMany({
      where: { event_type: 'online_order.status_changed' },
    });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({
      sale_id: order.id,
      from_status: 'PENDING',
      to_status: 'CONFIRMED',
    });
  });
});
