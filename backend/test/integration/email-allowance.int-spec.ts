import { CampaignRunnerService } from '../../src/campaigns/campaign-runner.service';
import { CampaignService } from '../../src/campaigns/campaign.service';
import { EmailAllowanceService } from '../../src/campaigns/email-allowance.service';
import { CampaignEstimateService } from '../../src/campaigns/campaign-estimate.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { EmailService } from '../../src/email/email.service';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const KEY = 'messaging.monthly_email_allowance';
const BODY = 'Eid sale at {shop_name}, {customer_name}.';

/** D-120: the plan's monthly campaign email allowance */
describe('monthly email allowance: counting, hard stop, partial send, exemptions (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let campaigns: CampaignService;
  let allowance: EmailAllowanceService;
  let estimator: CampaignEstimateService;
  let runner: CampaignRunnerService;
  let email: EmailService;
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
    campaigns = get(CampaignService);
    allowance = get(EmailAllowanceService);
    estimator = get(CampaignEstimateService);
    runner = get(CampaignRunnerService);
    email = get(EmailService);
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
  async function setLimit(limit: number | null) {
    await db.planFeature.create({
      data: {
        plan_id: c.w.tenant.plan.id,
        feature_key: KEY,
        limit_value: limit,
      },
    });
    await clearCache();
  }
  const draft = (over: Record<string, unknown> = {}) => {
    n += 1;
    return campaigns.create(c.shop, c.manager.id, {
      name: `Mail ${n}`,
      channel: 'EMAIL',
      subject: 'Eid at {shop_name}',
      body: BODY,
      ...over,
    });
  };
  const people = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      n += 1;
      await c.customer({ email: `p${n}@example.test` });
    }
  };
  async function finished(campaignId: number) {
    for (let i = 0; i < 100; i += 1) {
      const run = await db.campaignRun.findFirst({
        where: { campaign_id: campaignId },
        orderBy: { id: 'desc' },
      });
      if (
        run &&
        ['COMPLETED', 'STOPPED', 'FAILED', 'CANCELLED', 'PAUSED'].includes(
          run.status,
        )
      ) {
        return run;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The run did not finish');
  }
  const log = (data: Record<string, unknown>) =>
    db.emailLog.create({
      data: {
        to_email: 'x@example.test',
        kind: 'campaign',
        stream: 'campaign',
        provider: 'memory',
        status: 'SENT',
        consumer_id: c.shop,
        ...data,
      } as never,
    });

  it('[BE-EALW-100] {EmailAllowanceService.status} (happy-path) a plan without the feature, or with a blank number, has no limit: nothing is counted or stopped', async () => {
    expect(await allowance.status(c.shop)).toMatchObject({
      limit: null,
      remaining: null,
      used: 0,
    });
    await setLimit(null);
    expect(await allowance.status(c.shop)).toMatchObject({
      limit: null,
      remaining: null,
    });
    await people(4);
    const made = await draft();
    await campaigns.send(c.shop, made.id);
    const run = await finished(made.id);
    expect(run.status).toBe('COMPLETED');
    expect(mail.sent).toHaveLength(4);
  });

  it('[BE-EALW-101] {CampaignRunnerService.processRun} (happy-path) a campaign larger than what is left sends up to the rest, pauses with a readable reason and never goes over', async () => {
    await setLimit(3);
    await people(5);
    const made = await draft();
    await campaigns.send(c.shop, made.id);
    const run = await finished(made.id);
    expect(run.status).toBe('PAUSED');
    expect(run.error).toContain('used up (3 of 3)');
    expect(run.error).toContain('The rest of the audience was not mailed');
    expect(mail.sent).toHaveLength(3);
    const after = await campaigns.get(c.shop, made.id);
    expect(after.status).toBe('PAUSED');
    expect(await allowance.status(c.shop)).toMatchObject({
      limit: 3,
      used: 3,
      remaining: 0,
    });
    expect(
      await db.campaignRecipient.count({
        where: { campaign_id: made.id, status: 'ACCEPTED' },
      }),
    ).toBe(3);
  });

  it('[BE-EALW-102] {CampaignService.send} {CampaignService.resume} {EmailAllowanceService.usedUpMessage} (failure) once the allowance is used up a new email campaign is refused with a readable sentence, and so is resuming; the test send still goes', async () => {
    await setLimit(2);
    await people(2);
    const first = await draft();
    await campaigns.send(c.shop, first.id);
    expect((await finished(first.id)).status).toBe('COMPLETED');
    expect((await allowance.status(c.shop)).remaining).toBe(0);

    const second = await draft();
    await expect(campaigns.send(c.shop, second.id)).rejects.toThrow(
      /email allowance for this month is used up \(2 of 2\)\. Campaign emails can be sent again from 1 [A-Z][a-z]+\./,
    );
    expect((await campaigns.get(c.shop, second.id)).status).toBe('DRAFT');
    const before = mail.sent.length;
    const test = await campaigns.testSend(
      c.shop,
      second.id,
      { email: 'owner@example.test' },
      'k1',
    );
    expect(test.status).toBeDefined();
    expect(mail.sent.length).toBe(before + 1);
    expect(mail.sent[mail.sent.length - 1].subject).toContain('[TEST]');
    // the test send is on the transactional stream, so it did not use the allowance
    expect((await allowance.status(c.shop)).used).toBe(2);
  });

  it('[BE-EALW-103] {EmailAllowanceService.status} (happy-path) only campaign mail the provider took counts, for this shop, this Dhaka month; the month turns at Dhaka midnight', async () => {
    await setLimit(100);
    const now = new Date('2026-12-10T06:00:00Z');
    // counted: sent, delivered, bounced, complained
    for (const status of ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED']) {
      await log({ status, created_at: new Date('2026-12-05T10:00:00Z') });
    }
    // not counted: failed and suppressed never went out; other streams and other shops are not campaign mail
    await log({
      status: 'FAILED',
      created_at: new Date('2026-12-05T10:00:00Z'),
    });
    await log({
      status: 'SUPPRESSED',
      created_at: new Date('2026-12-05T10:00:00Z'),
    });
    await log({
      stream: 'transactional',
      kind: 'invoice',
      created_at: new Date('2026-12-05T10:00:00Z'),
    });
    await log({
      stream: 'transactional',
      kind: 'campaign-test',
      created_at: new Date('2026-12-05T10:00:00Z'),
    });
    await log({
      consumer_id: null,
      created_at: new Date('2026-12-05T10:00:00Z'),
    });
    // Dhaka midnight: 17:59Z on 30 Nov is still November, 18:00Z is 1 December
    await log({ created_at: new Date('2026-11-30T17:59:59Z') });
    await log({ created_at: new Date('2026-11-30T18:00:00Z') });
    const december = await allowance.status(c.shop, now);
    expect(december).toMatchObject({
      limit: 100,
      used: 5,
      remaining: 95,
      month: '2026-12',
      resets_on: '2027-01-01',
      resets_text: '1 January',
    });
    // the allowance starts again in the next month: December's mail does not count in January
    const january = await allowance.status(
      c.shop,
      new Date('2026-12-31T18:00:00Z'),
    );
    expect(january).toMatchObject({
      used: 0,
      month: '2027-01',
      resets_text: '1 February',
    });
    const november = await allowance.status(
      c.shop,
      new Date('2026-11-30T17:59:00Z'),
    );
    expect(november).toMatchObject({
      used: 1,
      month: '2026-11',
      resets_text: '1 December',
    });
  });

  it('[BE-EALW-104] {EmailAllowanceService.status} (edge) mail handed to the queue and not yet logged counts, once, and stops counting twice when its log row arrives', async () => {
    await setLimit(10);
    await people(1);
    const made = await draft();
    const run = await db.campaignRun.create({
      data: {
        consumer_id: c.shop,
        campaign_id: made.id,
        status: 'EXPANDING',
        scheduled_for: new Date(),
      } as never,
    });
    const recipient = await db.campaignRecipient.create({
      data: {
        consumer_id: c.shop,
        campaign_id: made.id,
        run_id: run.id,
        email: 'queued@example.test',
        status: 'ACCEPTED',
      },
    });
    expect((await allowance.status(c.shop)).used).toBe(1);
    await log({ recipient_id: recipient.id, campaign_id: made.id });
    expect((await allowance.status(c.shop)).used).toBe(1);
    // a mail that failed at the provider is not counted as sent
    await db.emailLog.updateMany({ data: { status: 'FAILED' } });
    expect((await allowance.status(c.shop)).used).toBe(1);
  });

  it('[BE-EALW-105] {EmailService.send} (happy-path) order, invoice, receipt, code and login mail is never blocked, even with the allowance at zero', async () => {
    await setLimit(0);
    expect((await allowance.status(c.shop)).remaining).toBe(0);
    for (const kind of ['invoice', 'order-placed', 'auth-code', 'receipt']) {
      const outcome = await email.send(
        {
          to: `${kind}@example.test`,
          subject: kind,
          text: kind,
          html: `<p>${kind}</p>`,
          kind,
          stream: 'transactional',
          context: { consumerId: c.shop },
        },
        { direct: true },
      );
      expect(outcome.status).toBe('sent');
    }
    expect(mail.sent.map((m) => m.kind)).toEqual([
      'invoice',
      'order-placed',
      'auth-code',
      'receipt',
    ]);
    expect((await allowance.status(c.shop)).used).toBe(0);
  });

  it('[BE-EALW-106] {CampaignEstimateService.estimate} (happy-path) the cost estimate says whether the audience fits in what is left and how many it will reach', async () => {
    await people(6);
    const unlimited = await estimator.estimate(c.shop, {
      channel: 'EMAIL',
      body: BODY,
    });
    expect(
      (unlimited as { email_allowance: { message: string | null } })
        .email_allowance.message,
    ).toBeNull();

    await setLimit(10);
    await log({});
    await log({});
    await log({});
    await log({});
    await log({});
    await log({});
    const partial = (await estimator.estimate(c.shop, {
      channel: 'EMAIL',
      body: BODY,
    })) as {
      email_allowance: {
        remaining: number;
        will_send: number;
        audience: number;
        fits: boolean;
        message: string;
        used: number;
        limit: number;
      };
    };
    expect(partial.email_allowance).toMatchObject({
      limit: 10,
      used: 6,
      remaining: 4,
      audience: 6,
      will_send: 4,
      fits: false,
    });
    expect(partial.email_allowance.message).toContain(
      'Only 4 emails are left this month',
    );
    expect(partial.email_allowance.message).toContain('first 4 of 6');
    await log({});
    await log({});
    await log({});
    await log({});
    const none = (await estimator.estimate(c.shop, {
      channel: 'EMAIL',
      body: BODY,
    })) as { email_allowance: { message: string; will_send: number } };
    expect(none.email_allowance.will_send).toBe(0);
    expect(none.email_allowance.message).toContain('used up (10 of 10)');
  });

  it('[BE-EALW-107] {CampaignRunnerService.startRun} (failure) a repeating campaign whose occurrence comes due with nothing left stops that run with the reason and is not charged or sent', async () => {
    await setLimit(1);
    await log({});
    await people(3);
    const made = await draft({
      kind: 'RECURRING',
      recurrence: { frequency: 'DAILY', minute: 600 },
    });
    await db.campaign.update({
      where: { id: made.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    const started = await runner.startRun(made.id, new Date());
    expect(started).toBeNull();
    const run = await db.campaignRun.findFirstOrThrow({
      where: { campaign_id: made.id },
    });
    expect(run.status).toBe('STOPPED');
    expect(run.error).toContain('used up (1 of 1)');
    expect(mail.sent).toHaveLength(0);
  });

  it('[BE-EALW-108] {CampaignRunnerService.processRun} (happy-path) a paused-by-allowance run carries on from where it stopped after the month turns, without mailing anyone twice', async () => {
    await setLimit(2);
    await people(4);
    const made = await draft();
    await campaigns.send(c.shop, made.id);
    expect((await finished(made.id)).status).toBe('PAUSED');
    expect(mail.sent).toHaveLength(2);
    // The month turns: last month's mail no longer counts
    await db.emailLog.updateMany({
      where: { consumer_id: c.shop },
      data: { created_at: new Date('2020-01-15T00:00:00Z') },
    });
    await db.campaignRecipient.updateMany({
      where: { campaign_id: made.id },
      data: { created_at: new Date('2020-01-15T00:00:00Z') },
    });
    expect((await allowance.status(c.shop)).remaining).toBe(2);
    await campaigns.resume(c.shop, made.id);
    for (let i = 0; i < 100 && mail.sent.length < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(mail.sent).toHaveLength(4);
    expect(new Set(mail.sent.map((m) => m.to)).size).toBe(4);
  });

  it('[BE-EALW-109] {EmailAllowanceService.status} (permission) GET /consumer/campaigns/email-allowance shows the usage to anyone who can see campaigns and to nobody else', async () => {
    await setLimit(5000);
    await log({});
    const viewer = await c.w.tenant.user(['campaigns.view'] as never);
    const res = await api(context.app)
      .as(viewer)
      .get('/consumer/campaigns/email-allowance');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ limit: 5000, used: 1, remaining: 4999 });
    const nobody = await c.w.tenant.user(['sales'] as never);
    const denied = await api(context.app)
      .as(nobody)
      .get('/consumer/campaigns/email-allowance');
    expect(denied.status).toBe(403);
  });
});
