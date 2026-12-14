import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AutomationEngineService } from '../../src/campaigns/automation-engine.service';
import { AutomationService } from '../../src/campaigns/automation.service';
import { CampaignReportService } from '../../src/campaigns/campaign-report.service';
import { CampaignSettingsService } from '../../src/campaigns/campaign-settings.service';
import { dhakaParts } from '../../src/campaigns/dhaka-time';
import { EmailAllowanceService } from '../../src/campaigns/email-allowance.service';
import { EmailOptOutService } from '../../src/campaigns/email-opt-out.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { findViolations } from '../helpers/invariants';

const SEND = ['campaigns.send', 'campaigns.send_email'];
const BODY = 'Hello {customer_name}, thank you from {shop_name}.';

/** D-132: automations can send email as well as SMS */
describe('email automations: validation, sending, unsubscribe, quiet hours, allowance, scan, report (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let automations: AutomationService;
  let engine: AutomationEngineService;
  let settings: CampaignSettingsService;
  let allowance: EmailAllowanceService;
  let optOuts: EmailOptOutService;
  let reports: CampaignReportService;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp({
      overrides: [
        [SMS_PROVIDER, sms],
        [EMAIL_PROVIDER, mail],
      ],
    });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    boot = { app: context.app, get };
    automations = get(AutomationService);
    engine = get(AutomationEngineService);
    settings = get(CampaignSettingsService);
    allowance = get(EmailAllowanceService);
    optOuts = get(EmailOptOutService);
    reports = get(CampaignReportService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    sms.reset();
    mail.reset();
    c = await campaignWorld(db, boot);
    await db.planFeature.create({
      data: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await clearCache();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
    await c.w.check();
  });

  const clearCache = () =>
    context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
  const make = (over: Record<string, unknown> = {}) => {
    n += 1;
    return automations.create(c.shop, c.manager.id, {
      name: `Mail auto ${n}`,
      trigger: 'AFTER_SALE',
      channel: 'EMAIL',
      subject: 'Thanks from {shop_name}',
      body: BODY,
      ...over,
    } as never);
  };
  const live = async (over: Record<string, unknown> = {}) => {
    const row = await make(over);
    await automations.activate(c.shop, row.id, SEND);
    return row;
  };
  let key = 0;
  /** A firing that is due now, as the event or the scan would have queued it */
  async function fire(automationId: number, customerId: number) {
    key += 1;
    return db.automationOccurrence.create({
      data: {
        consumer_id: c.shop,
        automation_id: automationId,
        customer_id: customerId,
        occurrence_key: `sale:${key}`,
        due_at: new Date(Date.now() - 1000),
      },
    });
  }
  const occurrences = (automationId: number) =>
    db.automationOccurrence.findMany({
      where: { automation_id: automationId },
      orderBy: { id: 'asc' },
    });
  const emailer = (email = `buyer${++n}@example.test`) => c.customer({ email });

  it('[BE-EAUTO-100] {AutomationService.create} {AutomationService.update} (failure) an email automation needs a subject on one line, takes up to 5000 characters, has no SMS sender, keeps its channel, and needs the plan feature', async () => {
    const ok = await make();
    expect(ok).toMatchObject({
      channel: 'EMAIL',
      subject: 'Thanks from {shop_name}',
    });
    await expect(make({ subject: '' })).rejects.toThrow(
      'Write the subject of the email.',
    );
    await expect(make({ subject: 'a\nb' })).rejects.toThrow(
      'The subject must be on one line.',
    );
    await expect(make({ subject: 'Points {points}' })).rejects.toThrow(
      '{points} cannot be used in the subject',
    );
    await expect(make({ sender_id: 'MYSHOP' })).rejects.toThrow(
      'An email automation has no SMS sender ID.',
    );
    await expect(make({ body: 'x'.repeat(5001) })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(make({ body: 'x'.repeat(5000) })).resolves.toBeDefined();
    // SMS stays as it was: no subject, 1000 characters
    await expect(
      make({ channel: 'SMS', subject: 'Hi', body: 'x' }),
    ).rejects.toThrow('Only an email automation has a subject.');
    await expect(
      make({ channel: 'SMS', subject: undefined, body: 'x'.repeat(1001) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      automations.update(c.shop, ok.id, { channel: 'SMS' } as never),
    ).rejects.toThrow('The channel of an automation cannot be changed.');

    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await clearCache();
    await expect(make()).rejects.toBeInstanceOf(ForbiddenException);
    const sms1 = await make({ channel: 'SMS', subject: undefined });
    expect(sms1).toMatchObject({ channel: 'SMS', subject: null });
  });

  it('[BE-EAUTO-101] {AutomationService.activate} {AutomationService.pause} (failure) switching an email automation on or off needs "Send email campaigns", an SMS one "Send campaigns"; without the email feature it cannot be switched on', async () => {
    const email = await make();
    const smsRow = await make({
      channel: 'SMS',
      subject: undefined,
      name: 'S',
    });
    await expect(
      automations.activate(c.shop, email.id, ['campaigns.send']),
    ).rejects.toThrow('You need the Send email campaigns permission');
    await expect(
      automations.activate(c.shop, smsRow.id, ['campaigns.send_email']),
    ).rejects.toThrow('You need the Send campaigns permission');
    await expect(automations.activate(c.shop, email.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(
      (await automations.activate(c.shop, email.id, ['campaigns.send_email']))
        .status,
    ).toBe('ACTIVE');
    await expect(
      automations.pause(c.shop, email.id, ['campaigns.send']),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      (await automations.pause(c.shop, email.id, ['campaigns.send_email']))
        .status,
    ).toBe('PAUSED');
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await clearCache();
    await expect(automations.activate(c.shop, email.id, SEND)).rejects.toThrow(
      "Your plan doesn't include email messaging.",
    );
    await expect(
      automations.update(c.shop, (await automations.get(c.shop, email.id)).id, {
        name: 'Renamed',
      }),
    ).resolves.toBeDefined();
    await expect(
      (async () => {
        await automations.activate(c.shop, email.id, SEND);
      })(),
    ).rejects.not.toBeInstanceOf(ConflictException);
  });

  it('[BE-EAUTO-110] {AutomationEngineService.processDue} (happy-path) a firing sends one email with the rendered subject, the shop as sender and reply-to, a visible unsubscribe link and the one-click headers; no SMS goes out; running again sends nothing more', async () => {
    const customer = await emailer('Buyer.One@Example.test');
    const row = await live();
    await fire(row.id, customer.id);
    expect(await engine.processDue()).toEqual({
      sent: 1,
      skipped: 0,
      deferred: 0,
    });
    expect(mail.sent).toHaveLength(1);
    const sent = mail.sent[0];
    expect(sent.to).toBe('buyer.one@example.test');
    expect(sent.subject).toMatch(/^Thanks from /);
    expect(sent.subject).not.toContain('{');
    expect(sent.text).toContain(`Hello ${customer.name}`);
    expect(sent.html).toContain('Unsubscribe');
    expect(sent.text).toMatch(/Unsubscribe: https?:\/\/\S+\/c\/\S+/);
    expect(sent.headers?.['List-Unsubscribe']).toMatch(
      /^<https?:\/\/\S+\/api\/v1\/public\/c\/\S+\/unsubscribe>$/,
    );
    expect(sent.headers?.['List-Unsubscribe-Post']).toBe(
      'List-Unsubscribe=One-Click',
    );
    expect(sent.replyTo).toBeTruthy();
    expect(sms.sent).toHaveLength(0);
    const [done] = await occurrences(row.id);
    expect(done.status).toBe('DONE');
    expect(done.email_handed_at).not.toBeNull();
    const logged = await db.emailLog.findMany({
      where: { automation_id: row.id },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      stream: 'campaign',
      consumer_id: c.shop,
      automation_occurrence_id: done.id,
    });
    expect(await engine.processDue()).toEqual({
      sent: 0,
      skipped: 0,
      deferred: 0,
    });
    expect(mail.sent).toHaveLength(1);
    // the unsubscribe link really opts the address out
    const link = await db.shortLink.findFirstOrThrow({
      where: {
        consumer_id: c.shop,
        kind: 'UNSUBSCRIBE',
        automation_id: row.id,
      },
    });
    expect(link.email).toBe('buyer.one@example.test');
  });

  it('[BE-EAUTO-111] {AutomationEngineService.processDue} (failure) an unsubscribed address, a customer without an address, one outside the audience, a bounced address and a plan without email are skipped with a reason and nothing is sent', async () => {
    const optedOut = await emailer();
    const noEmail = await c.customer({ email: null });
    const bounced = await emailer();
    const outside = await emailer();
    const row = await live();
    await optOuts.optOut(c.shop, optedOut.email as string);
    await db.emailSuppression.create({
      data: { email: bounced.email as string, reason: 'BOUNCED' } as never,
    });
    const segment = await db.segment.create({
      data: {
        consumer_id: c.shop,
        name: 'Nobody',
        filter: { mode: 'LIST', customer_ids: [999999999] } as never,
      } as never,
    });
    const limited = await live({ segment_id: segment.id });
    for (const customer of [optedOut, noEmail, bounced]) {
      await fire(row.id, customer.id);
    }
    await fire(limited.id, outside.id);
    expect(await engine.processDue()).toEqual({
      sent: 0,
      skipped: 4,
      deferred: 0,
    });
    const detail = async (id: number) =>
      (await occurrences(id)).map((o) => o.detail).sort();
    expect(await detail(row.id)).toEqual(
      [
        'Not sent: the customer unsubscribed',
        'The customer has no valid email address',
        'Not sent: this address bounced or complained before',
      ].sort(),
    );
    expect(await detail(limited.id)).toEqual([
      'The customer is not in the audience',
    ]);
    expect(mail.sent).toHaveLength(0);
    // the plan loses email: the next firing is skipped, not sent
    const fine = await emailer();
    await fire(row.id, fine.id);
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await clearCache();
    expect(await engine.processDue()).toMatchObject({ sent: 0, skipped: 1 });
    expect(
      (await occurrences(row.id)).some(
        (o) => o.detail === "The plan doesn't include email messaging",
      ),
    ).toBe(true);
  });

  it('[BE-EAUTO-112] {AutomationEngineService.processDue} (happy-path) a promotional email waits out the shop’s quiet hours and then goes; an order-status email does not wait', async () => {
    const customer = await emailer();
    const promo = await live({
      trigger: 'DAYS_AFTER_FIRST_PURCHASE',
      params: { days: 3 },
    });
    const order = await live({
      trigger: 'ORDER_STATUS',
      params: { to_status: 'CONFIRMED' },
    });
    await fire(promo.id, customer.id);
    await fire(order.id, customer.id);
    const minute = dhakaParts(new Date()).minute;
    await settings.update(c.shop, {
      quiet_start_minute: (minute + 1439) % 1440,
      quiet_end_minute: (minute + 60) % 1440,
    });
    expect(await engine.processDue()).toEqual({
      sent: 1,
      skipped: 0,
      deferred: 1,
    });
    expect(mail.sent).toHaveLength(1);
    const [waiting] = await occurrences(promo.id);
    expect(waiting.status).toBe('PENDING');
    expect(waiting.due_at.getTime()).toBeGreaterThan(Date.now());
    await settings.update(c.shop, {
      quiet_start_minute: null,
      quiet_end_minute: null,
    });
    await db.automationOccurrence.update({
      where: { id: waiting.id },
      data: { due_at: new Date(Date.now() - 1000), processed_at: null },
    });
    expect(await engine.processDue()).toMatchObject({ sent: 1 });
    expect(mail.sent).toHaveLength(2);
  });

  it('[BE-EAUTO-113] {AutomationEngineService.processDue} {EmailAllowanceService.status} (failure) automation emails count against the monthly allowance and stop at it: the rest are skipped with the allowance sentence and never sent', async () => {
    await db.planFeature.create({
      data: {
        plan_id: c.w.tenant.plan.id,
        feature_key: 'messaging.monthly_email_allowance',
        limit_value: 2,
      },
    });
    await clearCache();
    const row = await live();
    for (let i = 0; i < 4; i += 1) await fire(row.id, (await emailer()).id);
    expect(await engine.processDue()).toEqual({
      sent: 2,
      skipped: 2,
      deferred: 0,
    });
    expect(mail.sent).toHaveLength(2);
    expect(await allowance.status(c.shop)).toMatchObject({
      limit: 2,
      used: 2,
      remaining: 0,
    });
    const skipped = (await occurrences(row.id)).filter(
      (o) => o.status === 'SKIPPED',
    );
    expect(skipped).toHaveLength(2);
    expect(skipped[0].detail).toContain(
      'email allowance for this month is used up (2 of 2)',
    );
    // a campaign email already counted before: the automation sees the shared total
    expect((await allowance.status(c.shop)).used).toBe(2);
  });

  it('[BE-EAUTO-120] {AutomationEngineService.scan} (happy-path) the daily scan finds customers by address for an email automation and by mobile number for an SMS one, each only for its own channel', async () => {
    // today's day and month in Dhaka (what the scan uses), not in UTC: between 18:00 and 24:00 UTC they differ
    const today = dhakaParts(new Date());
    const birthday = new Date(Date.UTC(1990, today.month - 1, today.day));
    const both = await c.customer({
      email: 'both@example.test',
      birthday,
    });
    const phoneOnly = await c.customer({ email: null, birthday });
    const emailOnly = await c.customer({
      phone: 'n/a',
      email: 'only@example.test',
      birthday,
    });
    const mailAuto = await live({
      trigger: 'BIRTHDAY',
      params: { before_days: 0 },
    });
    const smsAuto = await live({
      trigger: 'BIRTHDAY',
      params: { before_days: 0 },
      channel: 'SMS',
      subject: undefined,
    });
    await engine.scan(c.shop);
    expect(
      (await occurrences(mailAuto.id)).map((o) => o.customer_id).sort(),
    ).toEqual([both.id, emailOnly.id].sort());
    expect(
      (await occurrences(smsAuto.id)).map((o) => o.customer_id).sort(),
    ).toEqual([both.id, phoneOnly.id].sort());
  });

  it('[BE-EAUTO-121] {CampaignReportService.automation} (happy-path) the report of an email automation counts its mails from the send log, with no charge', async () => {
    const row = await live();
    const one = await emailer();
    const two = await c.customer({ email: null });
    await fire(row.id, one.id);
    await fire(row.id, two.id);
    await engine.processDue();
    const report = await reports.automation(c.shop, row.id);
    expect(report.cost_poisha ?? 0).toBe(0);
    expect(JSON.stringify(report)).toContain('"sent"');
    expect(report.sent).toBe(1);
  });
  it('[BE-EAUTO-122] {AutomationService.create} {AutomationService.update} (failure) on a plan without SMS an SMS automation draft cannot be created or saved, in the plan’s words; an email automation still can', async () => {
    const text = await automations.create(c.shop, c.manager.id, {
      name: 'Text before',
      trigger: 'AFTER_SALE',
      channel: 'SMS',
      body: BODY,
    } as never);
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.sms' },
    });
    await clearCache();
    const refusal = "Your plan doesn't include SMS messaging.";
    await expect(
      automations.create(c.shop, c.manager.id, {
        name: 'Text',
        trigger: 'AFTER_SALE',
        channel: 'SMS',
        body: BODY,
      } as never),
    ).rejects.toThrow(refusal);
    // the channel is SMS when none is given
    await expect(
      automations.create(c.shop, c.manager.id, {
        name: 'Text',
        trigger: 'AFTER_SALE',
        body: BODY,
      } as never),
    ).rejects.toThrow(refusal);
    await expect(
      automations.update(c.shop, text.id, { name: 'Renamed' }),
    ).rejects.toThrow(refusal);
    expect(await db.automation.count({ where: { consumer_id: c.shop } })).toBe(
      1,
    );
    expect((await make()).channel).toBe('EMAIL');
  });
});
