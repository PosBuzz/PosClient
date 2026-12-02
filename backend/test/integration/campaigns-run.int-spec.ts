import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { QueueService } from '../../src/queue/queue.service';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SmsService } from '../../src/sms/sms.service';
import { CampaignEstimateService } from '../../src/campaigns/campaign-estimate.service';
import { CampaignMessengerService } from '../../src/campaigns/campaign-messenger.service';
import { CampaignReportService } from '../../src/campaigns/campaign-report.service';
import { CampaignRunnerService } from '../../src/campaigns/campaign-runner.service';
import { CampaignService } from '../../src/campaigns/campaign.service';
import { PromoCodeService } from '../../src/campaigns/promo-code.service';
import { SegmentService } from '../../src/campaigns/segment.service';
import { ShortLinkService } from '../../src/campaigns/short-link.service';
import { createPromotion, createTenant } from '../factories';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { findViolations } from '../helpers/invariants';

const BANGLA = 'ঈদ অফার {customer_name}';

describe('campaigns: estimate, lifecycle, runner, report (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let campaigns: CampaignService;
  let runner: CampaignRunnerService;
  let estimator: CampaignEstimateService;
  let messenger: CampaignMessengerService;
  let reports: CampaignReportService;
  let segments: SegmentService;
  let links: ShortLinkService;
  let codes: PromoCodeService;
  let credit: SmsCreditService;
  let smsService: SmsService;
  let queue: QueueService;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, sms]] });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    boot = { app: context.app, get };
    campaigns = get(CampaignService);
    runner = get(CampaignRunnerService);
    estimator = get(CampaignEstimateService);
    messenger = get(CampaignMessengerService);
    reports = get(CampaignReportService);
    segments = get(SegmentService);
    links = get(ShortLinkService);
    codes = get(PromoCodeService);
    credit = get(SmsCreditService);
    smsService = get(SmsService);
    queue = get(QueueService);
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
  const draft = (over: Record<string, unknown> = {}) =>
    campaigns.create(c.shop, c.manager.id, {
      name: `Camp ${Math.random()}`,
      kind: 'ONE_TIME',
      body: BANGLA,
      ...over,
    });
  /** Waits for the run that `send` started in the background (no queue in tests) */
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
  async function customers(n: number) {
    const rows = [];
    for (let i = 0; i < n; i += 1) rows.push(await c.customer());
    return rows;
  }
  /** Makes a scheduled campaign due now and starts its run, the way the worker's tick does */
  async function startNow(id: number) {
    await db.campaign.update({
      where: { id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    return runner.startRun(id);
  }
  const queueOn = () => {
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    return jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
  };

  // ---------------------------------------------------------------- estimate

  it('[BE-CAMP-200] {CampaignEstimateService.estimate} (happy-path) the audience, parts and cost are worked out from the real price table and balance', async () => {
    await customers(3);
    await c.topUp(10_000);
    const result = await estimator.estimate(c.shop, {
      body: 'ঈদ অফার! আজই আসুন',
    });
    expect(result.audience).toEqual({ reachable: 3, opted_out: 0 });
    expect(result.encoding).toBe('UCS-2');
    expect(result.segments).toBe(1);
    expect(result.unit_poisha).toBe(31);
    expect(result.per_message_poisha).toBe(31);
    expect(result.estimated_total_poisha).toBe(93);
    expect(result.balance_poisha).toBe(10_000);
    expect(result.shortfall_poisha).toBe(0);
    expect(result.shortfall_text).toBeNull();
    expect(result.sender).toBe('PosBuzz');
  });

  it('[BE-CAMP-201] {CampaignEstimateService.estimate} (happy-path) a short balance says how much more is needed; long text, the opt-out line and English text change the parts and add advice', async () => {
    await customers(2);
    const result = await estimator.estimate(c.shop, {
      body: 'Big Eid sale at our shop, come today',
      opt_out_link: true,
    });
    expect(result.shortfall_poisha).toBe(result.estimated_total_poisha);
    expect(result.shortfall_text).toMatch(/^You need ৳\d+\.\d\d more\.$/);
    expect(result.warnings.map((w) => w.code)).toEqual(['english_promotional']);
    expect(result.sample_text).toContain('সদস্যতা বাতিল');
    const long = await estimator.estimate(c.shop, { body: 'অ'.repeat(150) });
    expect(long.segments).toBe(3);
  });

  it('[BE-CAMP-202] {CampaignEstimateService.estimate} (cross-tenant) only this shop’s customers and balance are counted', async () => {
    await customers(2);
    const theirs = await other();
    await db.customer.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'X',
        phone: '01788888888',
        customer_type: 'regular',
      },
    });
    await c.topUp(5000, theirs.consumer.id);
    const result = await estimator.estimate(c.shop, { body: 'ঈদ' });
    expect(result.audience.reachable).toBe(2);
    expect(result.balance_poisha).toBe(0);
  });

  // ----------------------------------------------------------- create / edit

  it('[BE-CAMP-210] {CampaignService.create} {CampaignService.get} {CampaignService.list} {CampaignService.update} {CampaignService.remove} (happy-path) a campaign is drafted, read, listed, edited and deleted', async () => {
    const template = await db.messageTemplate.create({
      data: { consumer_id: c.shop, name: 'T', body: 'ঈদ {shop_name}' },
    });
    const made = await campaigns.create(c.shop, c.manager.id, {
      name: 'Eid',
      template_id: template.id,
    });
    expect(made).toMatchObject({
      status: 'DRAFT',
      kind: 'ONE_TIME',
      body: 'ঈদ {shop_name}',
      template_id: template.id,
    });
    expect((await campaigns.get(c.shop, made.id)).name).toBe('Eid');
    expect((await campaigns.list(c.shop)).map((x) => x.name)).toEqual(['Eid']);
    expect(await campaigns.list(c.shop, 'COMPLETED')).toEqual([]);
    const edited = await campaigns.update(c.shop, made.id, { body: 'নতুন' });
    expect(edited.body).toBe('নতুন');
    await campaigns.remove(c.shop, made.id);
    expect(await campaigns.list(c.shop)).toEqual([]);
  });

  it('[BE-CAMP-211] {CampaignService.create} {CampaignService.update} {CampaignService.remove} {CampaignService.get} (failure) bad schedules, unknown pointers, duplicate names, running campaigns and unknown ids are refused', async () => {
    await expect(
      campaigns.create(c.shop, null, { name: 'A', body: '{nope}' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      campaigns.create(c.shop, null, { name: 'A', kind: 'PERIOD', body: 'x' }),
    ).rejects.toThrow('Choose the first and last day.');
    await expect(
      campaigns.create(c.shop, null, {
        name: 'A',
        kind: 'RECURRING',
        body: 'x',
        recurrence: { frequency: 'WEEKLY', minute: 60, weekdays: [] },
      }),
    ).rejects.toThrow('at least one day');
    await expect(
      campaigns.create(c.shop, null, {
        name: 'A',
        body: 'x',
        offer_url: 'javascript:1',
      }),
    ).rejects.toThrow('http');
    await campaigns.create(c.shop, null, { name: 'A', body: 'x' });
    await expect(
      campaigns.create(c.shop, null, {
        name: 'A2',
        body: 'x',
        template_id: 999999,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      campaigns.create(c.shop, null, { name: 'B', template_id: 999999 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      campaigns.create(c.shop, null, {
        name: 'C',
        body: 'x',
        segment_id: 999999,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      campaigns.create(c.shop, null, {
        name: 'D',
        body: 'x',
        unique_codes: true,
        promotion_id: 999999,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      campaigns.create(c.shop, null, { name: 'A', body: 'x' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const live = await draft();
    await db.campaign.update({
      where: { id: live.id },
      data: { status: 'RUNNING' },
    });
    await expect(
      campaigns.update(c.shop, live.id, { body: 'y' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(campaigns.remove(c.shop, live.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(campaigns.get(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const same = await draft({ name: 'Same' });
    await expect(
      campaigns.update(c.shop, same.id, { name: 'A' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      campaigns.update(c.shop, 999999, { body: 'y' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('[BE-CAMP-212] {CampaignService.get} {CampaignService.update} {CampaignService.remove} {CampaignService.list} {CampaignService.runs} {CampaignService.recipients} {CampaignService.send} {CampaignService.pause} {CampaignService.resume} {CampaignService.cancel} {CampaignService.testSend} (cross-tenant) (failure) another shop cannot see or touch a campaign', async () => {
    const theirs = await other();
    const row = await db.campaign.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'Theirs',
        kind: 'ONE_TIME',
        body: 'x',
      },
    });
    await expect(campaigns.get(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      campaigns.update(c.shop, row.id, { body: 'y' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(campaigns.remove(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(campaigns.runs(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      campaigns.recipients(c.shop, row.id, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(campaigns.send(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(campaigns.pause(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(campaigns.resume(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(campaigns.cancel(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      campaigns.testSend(c.shop, row.id, '01711000000', 'key-12345'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await campaigns.list(c.shop)).toEqual([]);
    expect(
      (await db.campaign.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('DRAFT');
  });

  // ------------------------------------------------------------- send / run

  it('[BE-CAMP-220] {CampaignService.send} (failure) it is blocked before it starts when the balance cannot cover the audience, and says how much is missing', async () => {
    await customers(3);
    await c.topUp(50);
    const camp = await draft();
    await expect(campaigns.send(c.shop, camp.id)).rejects.toThrow(
      /Not enough balance\. You need ৳0\.\d\d more\. Top up and try again\./,
    );
    expect(
      (await db.campaign.findUniqueOrThrow({ where: { id: camp.id } })).status,
    ).toBe('DRAFT');
    expect(sms.sent).toHaveLength(0);
  });

  it('[BE-CAMP-221] {CampaignService.send} (failure) an empty audience, a sent campaign, no SMS feature, no sender and a schedule with no time left are refused', async () => {
    const camp = await draft();
    await c.topUp(10_000);
    await expect(campaigns.send(c.shop, camp.id)).rejects.toThrow(
      'nobody to send to',
    );
    await customers(1);
    await db.campaign.update({
      where: { id: camp.id },
      data: { status: 'PAUSED' },
    });
    await expect(campaigns.send(c.shop, camp.id)).rejects.toThrow(
      'Only a draft',
    );
    const past = await draft({
      kind: 'PERIOD',
      start_at: new Date('2020-01-01'),
      end_at: new Date('2020-01-05'),
      send_minute: 600,
    });
    await expect(campaigns.send(c.shop, past.id)).rejects.toThrow(
      'no time left',
    );
    const sender = await draft({ sender_id: 'NotMine' });
    await expect(campaigns.send(c.shop, sender.id)).rejects.toThrow(
      'not assigned to your shop',
    );
    // made while the plan still has SMS (a draft is refused without it); the plan then loses SMS
    const fresh = await draft();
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
      await expect(campaigns.send(c.shop, fresh.id)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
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

  it('[BE-CAMP-222] {CampaignService.send} {CampaignRunnerService.startRun} {CampaignRunnerService.processRun} (happy-path) a one-time campaign sends to every reachable customer once, by name, on the promotional route', async () => {
    const [a, b] = await customers(2);
    const optedOut = await c.customer();
    await db.smsOptOut.create({
      data: {
        consumer_id: c.shop,
        phone: `88${optedOut.phone}`,
        source: 'MANUAL',
      },
    });
    await c.topUp(10_000);
    const camp = await draft({ body: 'ঈদ অফার {customer_name}, {shop_name}' });
    await campaigns.send(c.shop, camp.id);
    const run = await finished(camp.id);
    expect(run).toMatchObject({
      status: 'COMPLETED',
      audience_total: 2,
      accepted: 2,
      skipped: 0,
      failed: 0,
    });
    expect(sms.sent.map((m) => m.to).sort()).toEqual(
      [`88${a.phone}`, `88${b.phone}`].sort(),
    );
    expect(sms.sent.every((m) => m.transactionType === 'P')).toBe(true);
    expect(sms.sent.find((m) => m.to === `88${a.phone}`)?.message).toBe(
      `ঈদ অফার ${a.name}, ${c.w.tenant.consumer.company_name}`,
    );
    const after = await db.campaign.findUniqueOrThrow({
      where: { id: camp.id },
    });
    expect(after).toMatchObject({ status: 'COMPLETED', next_run_at: null });
    expect(
      await db.smsMessage.count({
        where: { consumer_id: c.shop, purpose: 'campaign', status: 'SENT' },
      }),
    ).toBe(2);
    expect((await credit.balance(c.shop)).balancePoisha).toBe(10_000 - 62);
  });

  it('[BE-CAMP-223] {CampaignRunnerService.processRun} (happy-path) running the same run again messages nobody twice', async () => {
    await customers(3);
    await c.topUp(10_000);
    const camp = await draft();
    await campaigns.send(c.shop, camp.id);
    const run = await finished(camp.id);
    await db.campaignRun.update({
      where: { id: run.id },
      data: { status: 'PENDING', cursor_customer_id: 0 },
    });
    await runner.processRun(run.id);
    expect(sms.sent).toHaveLength(3);
    expect(
      await db.campaignRecipient.count({ where: { run_id: run.id } }),
    ).toBe(3);
    expect(
      (await db.campaignRun.findUniqueOrThrow({ where: { id: run.id } }))
        .accepted,
    ).toBe(3);
    expect(await runner.processRun(run.id)).toEqual({ result: 'skipped' });
  });

  it('[BE-CAMP-224] {CampaignRunnerService.processRun} (happy-path) a customer at the weekly limit is recorded as held back and not charged; a bad number is recorded as invalid', async () => {
    const [capped, fine] = await customers(2);
    await c.customer({ phone: '12345' });
    await c.topUp(10_000);
    for (const key of ['one', 'two']) {
      await smsService.send({
        consumerId: c.shop,
        to: capped.phone,
        body: 'earlier promo',
        type: 'P',
        idempotencyKey: `earlier:${key}`,
      });
    }
    const before = (await credit.balance(c.shop)).balancePoisha;
    const camp = await draft();
    await campaigns.send(c.shop, camp.id);
    const run = await finished(camp.id);
    expect(run).toMatchObject({ status: 'COMPLETED', accepted: 1, skipped: 1 });
    const rows = await db.campaignRecipient.findMany({
      where: { run_id: run.id },
      orderBy: { id: 'asc' },
    });
    expect(rows.map((r) => r.status).sort()).toEqual(['ACCEPTED', 'CAPPED']);
    expect(rows.find((r) => r.status === 'CAPPED')?.phone).toBe(
      `88${capped.phone}`,
    );
    expect(rows.find((r) => r.status === 'ACCEPTED')?.phone).toBe(
      `88${fine.phone}`,
    );
    expect(before - (await credit.balance(c.shop)).balancePoisha).toBe(31);
  });

  it('[BE-CAMP-225] {CampaignRunnerService.processRun} (happy-path) the run stops at zero balance: the rest are not messaged and the campaign is finished', async () => {
    await customers(4);
    await c.topUp(200);
    const camp = await draft();
    await db.campaign.update({
      where: { id: camp.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    const run = await runner.startRun(camp.id);
    expect(run).not.toBeNull();
    // The balance drops after the run began (another send used it): only two messages are affordable
    await credit.credit({
      consumerId: c.shop,
      amountPoisha: -140,
      kind: 'ADJUSTMENT',
      reference: 'drain',
      actorAdminId: null,
    });
    expect(await runner.processRun((run as { id: number }).id)).toEqual({
      result: 'stopped',
    });
    const done = await db.campaignRun.findUniqueOrThrow({
      where: { id: (run as { id: number }).id },
    });
    expect(done.status).toBe('STOPPED');
    expect(done.error).toContain('balance ran out');
    expect(done.accepted).toBe(1);
    expect(sms.sent).toHaveLength(1);
    expect(
      (await db.campaign.findUniqueOrThrow({ where: { id: camp.id } })).status,
    ).toBe('COMPLETED');
    expect(
      await db.campaignRecipient.count({
        where: { run_id: done.id, status: 'NO_BALANCE' },
      }),
    ).toBe(1);
  });

  it('[BE-CAMP-226] {CampaignRunnerService.startRun} (failure) nothing starts when it is not due, not scheduled, already claimed, short of balance, or the plan has no SMS', async () => {
    await customers(2);
    await c.topUp(10_000);
    const camp = await draft();
    expect(await runner.startRun(camp.id)).toBeNull();
    await db.campaign.update({
      where: { id: camp.id },
      data: {
        status: 'SCHEDULED',
        next_run_at: new Date(Date.now() + 3_600_000),
      },
    });
    expect(await runner.startRun(camp.id)).toBeNull();
    expect(await runner.startRun(999999)).toBeNull();
    await db.campaign.update({
      where: { id: camp.id },
      data: { next_run_at: new Date(Date.now() - 1000) },
    });
    const [first, second] = await Promise.all([
      runner.startRun(camp.id),
      runner.startRun(camp.id),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(
      await db.campaignRun.count({ where: { campaign_id: camp.id } }),
    ).toBe(1);
    // Short of balance: the run is stopped before it sends and the shop is told how much it needs
    await credit.credit({
      consumerId: c.shop,
      amountPoisha: -9_990,
      kind: 'ADJUSTMENT',
      reference: 'drain',
      actorAdminId: null,
    });
    const poor = await draft();
    await db.campaign.update({
      where: { id: poor.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    expect(await runner.startRun(poor.id)).toBeNull();
    const stopped = await db.campaignRun.findFirstOrThrow({
      where: { campaign_id: poor.id },
    });
    expect(stopped.status).toBe('STOPPED');
    expect(stopped.error).toMatch(/^Not enough balance: You need ৳/);
    expect(sms.sent).toHaveLength(0);
  });

  it('[BE-CAMP-227] {CampaignRunnerService.processRun} (failure) a shop whose plan lost SMS fails the run and pauses the campaign; a paused shop pauses it until resumed', async () => {
    await customers(2);
    await c.topUp(10_000);
    const camp = await draft();
    const run = await startNow(camp.id);
    await db.smsShopControl.create({
      data: { consumer_id: c.shop, paused: true, reason: 'abuse' },
    });
    expect(await runner.processRun((run as { id: number }).id)).toEqual({
      result: 'paused',
    });
    expect(
      (
        await db.campaignRun.findUniqueOrThrow({
          where: { id: (run as { id: number }).id },
        })
      ).status,
    ).toBe('PAUSED');
    expect(
      (await db.campaign.findUniqueOrThrow({ where: { id: camp.id } })).status,
    ).toBe('PAUSED');
    expect(
      await db.campaignRecipient.count({ where: { status: 'FAILED' } }),
    ).toBe(0);
    await db.smsShopControl.update({
      where: { consumer_id: c.shop },
      data: { paused: false },
    });
    await campaigns.resume(c.shop, camp.id);
    const done = await finished(camp.id);
    expect(done.status).toBe('COMPLETED');
    expect(sms.sent).toHaveLength(2);
    // The plan loses SMS before a run starts sending
    const next = await draft();
    const r2 = await startNow(next.id);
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
      expect(await runner.processRun((r2 as { id: number }).id)).toEqual({
        result: 'failed',
      });
      expect(
        (await db.campaign.findUniqueOrThrow({ where: { id: next.id } }))
          .status,
      ).toBe('PAUSED');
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

  it('[BE-CAMP-228] {CampaignRunnerService.processRun} {CampaignRunnerService.tick} (happy-path) a period campaign messages each customer once across its days; a recurring campaign runs again at its next time', async () => {
    const [a] = await customers(1);
    await c.topUp(10_000);
    const day = 86_400_000;
    const period = await draft({
      name: 'Period',
      kind: 'PERIOD',
      start_at: new Date(Date.now() - day),
      end_at: new Date(Date.now() + 5 * day),
      send_minute: 600,
    });
    await db.campaign.update({
      where: { id: period.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 2000) },
    });
    expect(await runner.tick()).toMatchObject({ started: 1 });
    const first = await db.campaignRun.findFirstOrThrow({
      where: { campaign_id: period.id },
    });
    await runner.processRun(first.id);
    expect(
      (await db.campaignRun.findUniqueOrThrow({ where: { id: first.id } }))
        .status,
    ).toBe('COMPLETED');
    const afterFirst = await db.campaign.findUniqueOrThrow({
      where: { id: period.id },
    });
    expect(afterFirst.status).toBe('SCHEDULED');
    expect((afterFirst.next_run_at as Date).getTime()).toBeGreaterThan(
      Date.now(),
    );
    // Next day's run: the customer was reached, so nobody is left to message
    const [b] = await customers(1);
    await db.campaign.update({
      where: { id: period.id },
      data: { next_run_at: new Date(Date.now() - 1000) },
    });
    const second = await runner.startRun(period.id);
    await runner.processRun((second as { id: number }).id);
    const recipients = await db.campaignRecipient.findMany({
      where: { campaign_id: period.id },
    });
    expect(recipients.filter((r) => r.phone === `88${a.phone}`)).toHaveLength(
      1,
    );
    expect(recipients.filter((r) => r.phone === `88${b.phone}`)).toHaveLength(
      1,
    );
    expect(sms.sent).toHaveLength(2);
    // A recurring campaign carries on to its next occurrence
    const weekly = await draft({
      name: 'Weekly',
      kind: 'RECURRING',
      recurrence: { frequency: 'DAILY', minute: 600 },
    });
    await db.campaign.update({
      where: { id: weekly.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    const before = sms.sent.length;
    await runner.tick();
    const run = await db.campaignRun.findFirstOrThrow({
      where: { campaign_id: weekly.id },
    });
    await runner.processRun(run.id);
    expect(run.scheduled_for.getTime()).toBeLessThan(Date.now());
    const next = await db.campaign.findUniqueOrThrow({
      where: { id: weekly.id },
    });
    expect(next.status).toBe('SCHEDULED');
    expect(sms.sent.length).toBeGreaterThan(before);
  });

  it('[BE-CAMP-229] {CampaignRunnerService.tick} {CampaignRunnerService.enqueueRun} (happy-path) a run a dead worker left behind is queued again with a fresh job id; with no queue nothing is queued', async () => {
    await customers(1);
    await c.topUp(10_000);
    const camp = await draft();
    const run = await startNow(camp.id);
    const id = (run as { id: number }).id;
    await runner.enqueueRun(id);
    const enqueue = queueOn();
    await db.$executeRaw`UPDATE campaign_runs SET updated_at = now() - interval '10 minutes' WHERE id = ${id}`;
    expect(await runner.tick()).toMatchObject({ requeued: 1 });
    expect(enqueue).toHaveBeenCalledWith(
      'campaign.expand',
      'campaign.expand',
      { run_id: id },
      expect.objectContaining({
        idempotencyKey: expect.stringContaining(`campaign-run:${id}:`),
      }),
    );
    await runner.enqueueRun(id);
    expect(enqueue).toHaveBeenLastCalledWith(
      'campaign.expand',
      'campaign.expand',
      { run_id: id },
      { idempotencyKey: `campaign-run:${id}` },
    );
  });

  // ------------------------------------------------- pause / resume / cancel

  it('[BE-CAMP-230] {CampaignService.pause} {CampaignService.resume} (happy-path) a scheduled campaign can be paused and put back; a paused run carries on from where it was', async () => {
    await customers(2);
    await c.topUp(10_000);
    const camp = await draft({ start_at: new Date(Date.now() + 3_600_000) });
    await campaigns.send(c.shop, camp.id);
    expect((await campaigns.pause(c.shop, camp.id)).status).toBe('PAUSED');
    expect(await runner.tick()).toMatchObject({ started: 0 });
    const resumed = await campaigns.resume(c.shop, camp.id);
    expect(resumed.status).toBe('SCHEDULED');
    expect(sms.sent).toHaveLength(0);
    // A run paused midway
    const second = await draft({ name: 'Second' });
    const run = await startNow(second.id);
    await campaigns.pause(c.shop, second.id);
    expect(
      (
        await db.campaignRun.findUniqueOrThrow({
          where: { id: (run as { id: number }).id },
        })
      ).status,
    ).toBe('PAUSED');
    expect(await runner.processRun((run as { id: number }).id)).toEqual({
      result: 'skipped',
    });
    const enqueue = queueOn();
    const back = await campaigns.resume(c.shop, second.id);
    expect(back.status).toBe('RUNNING');
    expect(enqueue).toHaveBeenCalled();
    expect(await runner.processRun((run as { id: number }).id)).toEqual({
      result: 'completed',
    });
    expect(await db.smsMessage.count({ where: { status: 'QUEUED' } })).toBe(2);
  });

  it('[BE-CAMP-231] {CampaignService.pause} {CampaignService.resume} {CampaignService.cancel} (failure) only the right states can be paused, resumed or cancelled', async () => {
    const camp = await draft();
    await expect(campaigns.pause(c.shop, camp.id)).rejects.toThrow(
      'Only a scheduled or running',
    );
    await expect(campaigns.resume(c.shop, camp.id)).rejects.toThrow(
      'Only a paused',
    );
    await campaigns.cancel(c.shop, camp.id);
    await expect(campaigns.cancel(c.shop, camp.id)).rejects.toThrow(
      'already cancelled',
    );
  });

  it('[BE-CAMP-232] {CampaignService.cancel} {CampaignMessengerService.cancelQueued} (happy-path) cancelling gives back the credit of messages still waiting in the queue and sends nothing more', async () => {
    await customers(3);
    await c.topUp(10_000);
    const enqueue = queueOn();
    const camp = await draft();
    const run = await startNow(camp.id);
    await runner.processRun((run as { id: number }).id);
    expect(enqueue).toHaveBeenCalled();
    expect(
      await db.smsMessage.count({
        where: { consumer_id: c.shop, status: 'QUEUED' },
      }),
    ).toBe(3);
    expect((await credit.balance(c.shop)).reservedPoisha).toBe(93);
    const result = await campaigns.cancel(c.shop, camp.id);
    expect(result.status).toBe('CANCELLED');
    expect(result.released_messages).toBe(3);
    expect(await db.smsMessage.count({ where: { status: 'BLOCKED' } })).toBe(3);
    expect(
      await db.campaignRecipient.count({ where: { status: 'CANCELLED' } }),
    ).toBe(3);
    expect(await credit.balance(c.shop)).toMatchObject({
      balancePoisha: 10_000,
      reservedPoisha: 0,
    });
    expect(
      await smsService.processMessage(
        String((await db.smsMessage.findFirstOrThrow()).id),
      ),
    ).toEqual({ result: 'skipped' });
    expect(sms.sent).toHaveLength(0);
    expect(await messenger.cancelQueued((run as { id: number }).id)).toBe(0);
  });

  // ------------------------------------------------ messages, codes and links

  it('[BE-CAMP-240] {CampaignMessengerService.send} {PromoCodeService.issueUnique} {ShortLinkService.createOffer} (happy-path) each recipient gets their own code, a tracked offer link and an opt-out line; a retry reuses them', async () => {
    const [a] = await customers(1);
    await c.topUp(10_000);
    const promo = await createPromotion(db, c.w.tenant);
    const camp = await draft({
      body: 'ঈদ {customer_name}: কোড {coupon_code} লিংক {offer_link}',
      promotion_id: promo.id,
      unique_codes: true,
      offer_url: 'https://shop.example/eid',
      opt_out_link: true,
    });
    await campaigns.send(c.shop, camp.id);
    const run = await finished(camp.id);
    expect(run.status).toBe('COMPLETED');
    const code = await db.promoCode.findFirstOrThrow({
      where: { campaign_id: camp.id },
    });
    expect(code).toMatchObject({
      kind: 'UNIQUE',
      phone: `88${a.phone}`,
      customer_id: a.id,
      promotion_id: promo.id,
    });
    const text = sms.sent[0].message;
    expect(text).toContain(`কোড ${code.code}`);
    const offer = await db.shortLink.findFirstOrThrow({
      where: { campaign_id: camp.id, kind: 'OFFER' },
    });
    expect(text).toContain(`/c/${offer.token}`);
    expect(offer.target_url).toBe(
      `https://shop.example/eid?promo=${code.code}`,
    );
    const unsub = await db.shortLink.findFirstOrThrow({
      where: { campaign_id: camp.id, kind: 'UNSUBSCRIBE' },
    });
    expect(text.endsWith(`সদস্যতা বাতিল: ${links.urlFor(unsub.token)}`)).toBe(
      true,
    );
    // The same recipient again: same code and links, no second message
    const recipient = await db.campaignRecipient.findFirstOrThrow({
      where: { run_id: run.id },
    });
    const spec = {
      consumerId: c.shop,
      shopName: 'S',
      body: camp.body,
      type: 'P' as const,
      purpose: 'campaign' as const,
      campaignId: camp.id,
      promotionId: promo.id,
      uniqueCodes: true,
      offerUrl: 'https://shop.example/eid',
      optOutLink: true,
    };
    const again = await messenger.send(
      spec,
      {
        customerId: a.id,
        name: a.name,
        phone: `88${a.phone}`,
        points: 0,
        due: 0,
        lastPurchase: null,
      },
      `campaign:${run.id}:88${a.phone}`,
      recipient.id,
    );
    expect(again.status).toBe('duplicate');
    expect(await db.promoCode.count({ where: { campaign_id: camp.id } })).toBe(
      1,
    );
    expect(
      await db.shortLink.count({
        where: { campaign_id: camp.id, kind: 'OFFER' },
      }),
    ).toBe(1);
    expect(sms.sent).toHaveLength(1);
  });

  it('[BE-CAMP-241] {CampaignMessengerService.send} (failure) a message to a bad number, an unusable sender or a paused platform is reported, not thrown', async () => {
    await c.topUp(10_000);
    const spec = {
      consumerId: c.shop,
      shopName: 'S',
      body: 'ঈদ',
      type: 'P' as const,
      purpose: 'campaign' as const,
      uniqueCodes: false,
      optOutLink: false,
    };
    const person = {
      customerId: null,
      name: null,
      phone: '12345',
      points: 0,
      due: 0,
      lastPurchase: null,
    };
    expect(await messenger.send(spec, person, 'k1', null)).toEqual({
      status: 'invalid_number',
    });
    expect(
      await messenger.send(
        { ...spec, senderId: 'Nope' },
        { ...person, phone: '8801711000000' },
        'k2',
        null,
      ),
    ).toEqual({ status: 'sender_not_allowed' });
    await db.smsPlatformControl.update({
      where: { id: 1 },
      data: { promotional_paused: true },
    });
    expect(
      await messenger.send(
        spec,
        { ...person, phone: '8801711000000' },
        'k3',
        null,
      ),
    ).toEqual({ status: 'blocked' });
    expect(sms.sent).toHaveLength(0);
  });

  it('[BE-CAMP-242] {CampaignService.testSend} (happy-path) a test goes to one number, marked as a test, and costs like any SMS', async () => {
    await c.topUp(10_000);
    const camp = await draft({ body: 'ঈদ {customer_name}' });
    const result = await campaigns.testSend(
      c.shop,
      camp.id,
      '01711223344',
      'test-key-1',
    );
    expect(result.status).toBe('accepted');
    expect(sms.sent[0].message.startsWith('[TEST] ঈদ ')).toBe(true);
    await campaigns.testSend(c.shop, camp.id, '01711223344', 'test-key-1');
    expect(sms.sent).toHaveLength(1);
    expect((await db.smsMessage.findFirstOrThrow()).purpose).toBe(
      'campaign_test',
    );
  });

  it('[BE-CAMP-243] {CampaignService.testSend} (failure) a bad number, no balance and a plan without SMS are refused', async () => {
    const camp = await draft();
    await expect(
      campaigns.testSend(c.shop, camp.id, '12345', 'test-key-2'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      campaigns.testSend(c.shop, camp.id, '01711223344', 'test-key-3'),
    ).rejects.toThrow('Not enough balance');
    jest.spyOn(smsService, 'isConfigured').mockReturnValue(false);
    await expect(
      campaigns.testSend(c.shop, camp.id, '01711223344', 'test-key-4'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  // ------------------------------------------------------- lists and reports

  it('[BE-CAMP-250] {CampaignService.runs} {CampaignService.recipients} (happy-path) runs and recipients are listed with their message status and cost, newest first and paged', async () => {
    await customers(3);
    await c.topUp(10_000);
    const camp = await draft();
    await campaigns.send(c.shop, camp.id);
    const run = await finished(camp.id);
    expect((await campaigns.runs(c.shop, camp.id)).map((r) => r.id)).toEqual([
      run.id,
    ]);
    const page = await campaigns.recipients(c.shop, camp.id, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      status: 'ACCEPTED',
      message_status: 'SENT',
      charged_poisha: 31,
    });
    expect(page.next_cursor).not.toBeNull();
    const rest = await campaigns.recipients(c.shop, camp.id, {
      limit: 2,
      cursor: page.next_cursor as number,
    });
    expect(rest.items).toHaveLength(1);
    expect(rest.next_cursor).toBeNull();
    expect(
      (await campaigns.recipients(c.shop, camp.id, { status: 'CAPPED' })).items,
    ).toEqual([]);
    expect(
      (await campaigns.recipients(c.shop, camp.id, { run_id: run.id })).items,
    ).toHaveLength(3);
  });

  it('[BE-CAMP-251] {CampaignReportService.campaign} {CampaignReportService.summary} (happy-path) the report counts messages, cost, clicks, codes and the sales that followed a click or a code', async () => {
    const [a, b] = await customers(2);
    await c.topUp(10_000);
    const promo = await createPromotion(db, c.w.tenant);
    const camp = await draft({
      body: 'ঈদ {coupon_code} {offer_link}',
      promotion_id: promo.id,
      unique_codes: true,
      offer_url: 'https://shop.example/eid',
    });
    await campaigns.send(c.shop, camp.id);
    await finished(camp.id);
    await db.smsMessage.updateMany({
      where: { to_number: `88${a.phone}` },
      data: { delivery_status: 'DELIVERED' },
    });
    await db.smsMessage.updateMany({
      where: { to_number: `88${b.phone}` },
      data: { delivery_status: 'UNDELIVERED' },
    });
    // a clicks the link, then buys within the window; b redeems their code on a sale
    const aLink = await db.shortLink.findFirstOrThrow({
      where: { campaign_id: camp.id, phone: `88${a.phone}`, kind: 'OFFER' },
    });
    await links.click(aLink.token, 'Mozilla/5.0');
    const variant = await c.w.stock({
      price: 400,
      batches: [{ qty: 10, cost: 100 }],
    });
    await c.w.sell([{ variant, qty: 1 }], { customer_id: a.id });
    const bCode = await db.promoCode.findFirstOrThrow({
      where: { campaign_id: camp.id, customer_id: b.id },
    });
    const bSale = await c.w.sell([{ variant, qty: 2 }], { customer_id: b.id });
    await db.$transaction((tx) =>
      codes.redeem(tx, {
        consumerId: c.shop,
        code: bCode.code,
        saleId: bSale.id,
        promotionId: promo.id,
        customerId: b.id,
        phone: `88${b.phone}`,
        discount: 5,
      }),
    );
    const report = await reports.campaign(c.shop, camp.id);
    expect(report).toMatchObject({
      recipients: 2,
      sent: 2,
      delivered: 1,
      sent_not_delivered: 1,
      failed: 0,
      held_back: 0,
      cost_poisha: 62,
      clicks: 1,
      clickers: 1,
      codes_made: 2,
      codes_redeemed: 1,
      sales_attributed: 2,
      attribution_days: 7,
    });
    expect(report.sales_attributed_amount).toBeGreaterThan(0);
    const summary = await reports.summary(c.shop);
    expect(summary).toMatchObject({
      messages: 2,
      delivered: 1,
      cost_poisha: 62,
      clicks: 1,
      codes_redeemed: 1,
    });
  });

  it('[BE-CAMP-252] {CampaignReportService.campaign} (failure) a click that is older than the window does not count as a sale it caused', async () => {
    const [a] = await customers(1);
    await c.topUp(10_000);
    const camp = await draft({
      body: 'ঈদ {offer_link}',
      offer_url: 'https://shop.example/eid',
    });
    await campaigns.send(c.shop, camp.id);
    await finished(camp.id);
    const link = await db.shortLink.findFirstOrThrow({
      where: { campaign_id: camp.id, kind: 'OFFER' },
    });
    await links.click(link.token, 'Mozilla/5.0');
    const variant = await c.w.stock({
      price: 400,
      batches: [{ qty: 10, cost: 100 }],
    });
    const sale = await c.w.sell([{ variant, qty: 1 }], { customer_id: a.id });
    await db.sale.update({
      where: { id: sale.id },
      data: { sale_date: new Date(Date.now() + 9 * 86_400_000) },
    });
    expect((await reports.campaign(c.shop, camp.id)).sales_attributed).toBe(0);
    await db.sale.update({
      where: { id: sale.id },
      data: { sale_date: new Date(Date.now() - 86_400_000) },
    });
    expect((await reports.campaign(c.shop, camp.id)).sales_attributed).toBe(0);
    await db.sale.update({
      where: { id: sale.id },
      data: { sale_date: new Date(Date.now() + 86_400_000) },
    });
    expect((await reports.campaign(c.shop, camp.id)).sales_attributed).toBe(1);
  });

  it('[BE-CAMP-253] {CampaignReportService.campaign} {CampaignReportService.automation} {CampaignReportService.summary} (cross-tenant) (failure) reports never include another shop and unknown ids are refused', async () => {
    const theirs = await other();
    const row = await db.campaign.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'T',
        kind: 'ONE_TIME',
        body: 'x',
      },
    });
    await expect(reports.campaign(c.shop, row.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(reports.campaign(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(reports.automation(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await reports.summary(theirs.consumer.id)).toMatchObject({
      messages: 0,
      clicks: 0,
    });
    expect((await segments.count(c.shop, { mode: 'FILTER' })).reachable).toBe(
      0,
    );
  });
});
