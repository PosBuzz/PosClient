import * as request from 'supertest';
import { ConfigService } from '../../src/config/config.service';
import { CampaignReportService } from '../../src/campaigns/campaign-report.service';
import {
  CampaignRunnerService,
  EMAIL_WAIT_MS,
  EMAIL_YIELD_MS,
} from '../../src/campaigns/campaign-runner.service';
import { CampaignService } from '../../src/campaigns/campaign.service';
import { EmailOptOutService } from '../../src/campaigns/email-opt-out.service';
import { SegmentService } from '../../src/campaigns/segment.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { EmailSuppressionService } from '../../src/email/email-suppression.service';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { QueueService } from '../../src/queue/queue.service';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const BODY = 'Eid sale at {shop_name}, {customer_name}.\n\nCome in this week.';

/** D-112: email campaigns beside SMS campaigns */
describe('email campaigns: audience, sending, unsubscribe, results, pacing, permissions (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let campaigns: CampaignService;
  let runner: CampaignRunnerService;
  let segments: SegmentService;
  let reports: CampaignReportService;
  let optOuts: EmailOptOutService;
  let suppression: EmailSuppressionService;
  let queue: QueueService;
  let config: ConfigService;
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
    runner = get(CampaignRunnerService);
    segments = get(SegmentService);
    reports = get(CampaignReportService);
    optOuts = get(EmailOptOutService);
    suppression = get(EmailSuppressionService);
    queue = get(QueueService);
    config = get(ConfigService);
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
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
    await c.w.check();
  });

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
  const person = (email: string | null, over: Record<string, unknown> = {}) =>
    c.customer({ email, name: email?.split('@')[0] ?? 'Nobody', ...over });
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
  const as = async (permissions: string[]) =>
    api(context.app).as(await c.w.tenant.user(permissions as never[]));

  // ------------------------------------------------------------------ draft

  it('[BE-ECAMP-100] {CampaignService.create} (happy-path) an email campaign has a channel, a subject and no sender; the channel never changes', async () => {
    const made = await draft();
    expect(made).toMatchObject({
      channel: 'EMAIL',
      subject: 'Eid at {shop_name}',
      sender_id: null,
      status: 'DRAFT',
    });
    const edited = await campaigns.update(c.shop, made.id, {
      subject: 'New subject',
    });
    expect(edited.subject).toBe('New subject');
    await expect(
      campaigns.update(c.shop, made.id, { channel: 'SMS' }),
    ).rejects.toThrow('The channel of a campaign cannot be changed');
    // an SMS campaign is unchanged: no subject, channel SMS
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text',
      body: 'ঈদ',
    });
    expect(text).toMatchObject({ channel: 'SMS', subject: null });
  });

  it('[BE-ECAMP-101] (failure) an email campaign needs a one-line subject, takes no sender ID, and an SMS campaign takes no subject', async () => {
    await expect(draft({ subject: undefined })).rejects.toThrow(
      'Write the subject of the email.',
    );
    await expect(draft({ subject: 'one\ntwo' })).rejects.toThrow(
      'The subject must be on one line.',
    );
    await expect(draft({ subject: 'x'.repeat(151) })).rejects.toThrow(
      'at most 150',
    );
    await expect(draft({ subject: 'Hello {coupon_code}' })).rejects.toThrow(
      'cannot be used in the subject',
    );
    await expect(draft({ sender_id: 'PosBuzz' })).rejects.toThrow(
      'no SMS sender ID',
    );
    await expect(
      campaigns.create(c.shop, c.manager.id, {
        name: 'Text',
        body: 'ঈদ',
        subject: 'No',
      }),
    ).rejects.toThrow('Only an email campaign has a subject.');
    await expect(draft({ body: 'x'.repeat(5001) })).rejects.toThrow(
      'at most 5000',
    );
    // an email may be longer than an SMS (670)
    await expect(draft({ body: 'y'.repeat(2000) })).resolves.toBeDefined();
  });

  it('[BE-ECAMP-102] {CampaignService.create} (failure) a shop whose plan has no email cannot make an email campaign; a pasted list of phone numbers cannot be its audience', async () => {
    const list = await segments.create(c.shop, null, {
      name: 'Pasted',
      filter: { mode: 'LIST', phones: ['01711111111'], consent: true },
    });
    await expect(draft({ segment_id: list.id })).rejects.toThrow(
      'pasted list of phone numbers',
    );
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await expect(draft()).rejects.toThrow(
      "Your plan doesn't include email messaging.",
    );
  });

  // --------------------------------------------------------------- audience

  it('[BE-ECAMP-110] {EmailOptOutService.optOut} {SegmentService.emailCount} {SegmentService.emailAudience} (happy-path) the audience is customers with a usable address who did not unsubscribe and did not bounce or complain; every other shop is left out', async () => {
    const ok = await person('ok@example.test');
    await person('Mixed@Example.TEST');
    await person(null);
    await person('not-an-address');
    const unsub = await person('unsub@example.test');
    const bounced = await person('bounced@example.test');
    await optOuts.optOut(c.shop, unsub.email as string);
    await suppression.suppress('bounced@example.test', 'BOUNCED');
    // another shop's customer and opt-out never touch this audience
    const theirs = await db.customer.create({
      data: {
        consumer_id: c.w.bystander.consumer.id,
        name: 'X',
        phone: '01788888888',
        email: 'x@example.test',
        customer_type: 'regular',
      },
    });
    await db.emailOptOut.create({
      data: {
        consumer_id: c.w.bystander.consumer.id,
        email: 'ok@example.test',
        source: 'MANUAL',
      },
    });
    await c.w.rebaseBystander();

    expect(await segments.emailCount(c.shop, null)).toEqual({
      reachable: 2,
      held_back: 3,
    });
    const page = await segments.emailAudience(c.shop, null, 0, 10);
    expect(page.rows.map((r) => r.email).sort()).toEqual([
      'mixed@example.test',
      'ok@example.test',
    ]);
    expect(page.rows.map((r) => r.customer_id)).not.toContain(theirs.id);
    expect(page.rows.map((r) => r.customer_id)).not.toContain(bounced.id);
    expect(page.rows.map((r) => r.customer_id)).toContain(ok.id);
    expect(page.next_cursor).toBeNull();
    // paging by customer id
    const first = await segments.emailAudience(c.shop, null, 0, 1);
    expect(first.rows).toHaveLength(1);
    expect(first.next_cursor).toBe(first.rows[0].customer_id);
  });

  it('[BE-ECAMP-111] {CampaignEstimateService.estimate} (happy-path) the estimate counts the people reached and holds back the rest, and says there is no charge: no price is invented for email', async () => {
    await person('a@example.test');
    await person('b@example.test');
    await person(null);
    const response = await (
      await as(['campaigns.create'])
    ).post('/consumer/campaigns/estimate', {
      channel: 'EMAIL',
      body: BODY,
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      channel: 'EMAIL',
      audience: { reachable: 2, opted_out: 0 },
      per_message_poisha: 0,
      estimated_total_poisha: 0,
      shortfall_poisha: 0,
    });
  });

  // ---------------------------------------------------------------- sending

  it('[BE-ECAMP-120] {CampaignRunnerService.processRun} {CampaignMessengerService.sendEmail} (happy-path) a run mails each person once on the campaign stream, with the shop as the display name and Reply-To, a visible unsubscribe link and the one-click headers, and charges nothing', async () => {
    const ann = await person('ann@example.test', { name: 'Ann' });
    await person('bob@example.test', { name: 'Bob' });
    await person(null);
    const made = await draft();
    await campaigns.send(c.shop, made.id);
    const run = await finished(made.id);
    expect(run).toMatchObject({
      status: 'COMPLETED',
      accepted: 2,
      audience_total: 2,
    });

    expect(mail.sent).toHaveLength(2);
    const toAnn = mail.lastTo('ann@example.test')!;
    expect(toAnn).toMatchObject({
      kind: 'campaign',
      stream: 'campaign',
      replyTo: c.w.tenant.consumer.email,
    });
    expect(toAnn.from).toContain(`"${c.w.tenant.consumer.company_name}"`);
    expect(toAnn.subject).toBe(`Eid at ${c.w.tenant.consumer.company_name}`);
    expect(toAnn.text).toContain('Ann');
    expect(toAnn.html).toContain('Come in this week.');
    // a visible link, in the text and in the html
    const link = /Unsubscribe: (https?:\/\/\S+\/c\/\S+)/.exec(toAnn.text)?.[1];
    expect(link).toBeTruthy();
    expect(toAnn.html).toContain(`href="${link}"`);
    // RFC 8058 one-click
    expect(toAnn.headers?.['List-Unsubscribe-Post']).toBe(
      'List-Unsubscribe=One-Click',
    );
    expect(toAnn.headers?.['List-Unsubscribe']).toMatch(
      /^<https?:\/\/[^>]+\/api\/v1\/public\/c\/[A-Za-z0-9]+\/unsubscribe>$/,
    );
    // no SMS, no charge, no credit movement
    expect(sms.sent).toHaveLength(0);
    expect(await db.smsMessage.count({ where: { consumer_id: c.shop } })).toBe(
      0,
    );
    // the send log carries the campaign, for the results below
    const logs = await db.emailLog.findMany({
      where: { campaign_id: made.id },
    });
    expect(logs).toHaveLength(2);
    expect(
      logs.every((l) => l.stream === 'campaign' && l.consumer_id === c.shop),
    ).toBe(true);
    expect(logs.map((l) => l.recipient_id).every((id) => id !== null)).toBe(
      true,
    );
    expect(ann.id).toBeGreaterThan(0);

    // once: starting the same occurrence again does not mail anyone twice
    const recipients = await db.campaignRecipient.findMany({
      where: { campaign_id: made.id },
    });
    expect(
      recipients.every(
        (r) => r.phone === null && r.email !== null && r.status === 'ACCEPTED',
      ),
    ).toBe(true);
    expect(await runner.processRun(run.id)).toEqual({ result: 'skipped' });
    expect(mail.sent).toHaveLength(2);
  });

  it('[BE-ECAMP-121] {CampaignService.testSend} (happy-path) a test email goes to the shop’s own address on the transactional stream and is marked [TEST]; a bad address and a missing one are refused', async () => {
    await person('ann@example.test');
    const made = await draft();
    await expect(
      campaigns.testSend(c.shop, made.id, { email: 'nope' }, 'key-00000001'),
    ).rejects.toThrow('not a valid email address');
    const result = await campaigns.testSend(
      c.shop,
      made.id,
      { email: 'Owner@Shop.test' },
      'key-00000001',
    );
    expect(result.status).toMatch(/sent|queued/);
    const sent = mail.lastTo('owner@shop.test')!;
    expect(sent.subject.startsWith('[TEST] ')).toBe(true);
    expect(sent.stream).toBe('transactional');
    // the same key twice is one mail
    await campaigns.testSend(
      c.shop,
      made.id,
      { email: 'Owner@Shop.test' },
      'key-00000001',
    );
    expect(mail.sent).toHaveLength(1);
    // an SMS campaign still takes a phone
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text',
      body: 'ঈদ',
    });
    await expect(
      campaigns.testSend(
        c.shop,
        text.id,
        { email: 'a@b.test' },
        'key-00000002',
      ),
    ).rejects.toThrow('not a Bangladeshi mobile number');
  });

  // ------------------------------------------------------------ unsubscribe

  it('[BE-ECAMP-130] {EmailOptOutService.isOptedOut} {ShortLinkService.unsubscribe} (happy-path) the visible link shows a page and its button, and the one-click POST of the header, both put the address on the shop’s email opt-out list; the next run skips it', async () => {
    await person('ann@example.test');
    await person('bob@example.test');
    const first = await draft();
    await campaigns.send(c.shop, first.id);
    await finished(first.id);
    const toAnn = mail.lastTo('ann@example.test')!;
    const token = /\/c\/([A-Za-z0-9]+)/.exec(toAnn.text)![1];
    // the page opens without changing anything
    const page = await request(context.app.getHttpServer())
      .get(`/c/${token}`)
      .set('Host', 'localhost');
    expect(page.status).toBe(200);
    expect(page.text).toContain(c.w.tenant.consumer.company_name);
    expect(await db.emailOptOut.count({ where: { consumer_id: c.shop } })).toBe(
      0,
    );

    // one-click: the header's own address, a POST, no body, no sign-in
    const oneClick =
      /<[^>]*\/api\/v1(\/public\/c\/[A-Za-z0-9]+\/unsubscribe)>/.exec(
        toAnn.headers?.['List-Unsubscribe'] ?? '',
      )![1];
    const response = await api(context.app).anonymous().post(oneClick);
    expect(response.status).toBeLessThan(300);
    expect(
      await db.emailOptOut.findMany({ where: { consumer_id: c.shop } }),
    ).toEqual([
      expect.objectContaining({
        email: 'ann@example.test',
        source: 'UNSUBSCRIBE_LINK',
      }),
    ]);
    // it did not become an SMS opt-out
    expect(await db.smsOptOut.count({ where: { consumer_id: c.shop } })).toBe(
      0,
    );

    mail.reset();
    const second = await draft();
    await campaigns.send(c.shop, second.id);
    await finished(second.id);
    expect(mail.sent.map((m) => m.to)).toEqual(['bob@example.test']);
  });

  it('[BE-ECAMP-131] {CampaignMessengerService.sendEmail} (failure) an address on the platform suppression list (bounced or complained) is never mailed, and it is held back, not failed', async () => {
    await person('ann@example.test');
    await person('bob@example.test');
    const made = await draft();
    await suppression.suppress('bob@example.test', 'COMPLAINED');
    await campaigns.send(c.shop, made.id);
    const run = await finished(made.id);
    expect(mail.sent.map((m) => m.to)).toEqual(['ann@example.test']);
    expect(run.accepted).toBe(1);
  });

  // ---------------------------------------------------------------- results

  it('[BE-ECAMP-140] {CampaignReportService.campaign} (happy-path) the report counts delivered, bounced and complained from the provider’s webhook results, and costs nothing', async () => {
    for (const email of ['a', 'b', 'c', 'd']) {
      await person(`${email}@example.test`);
    }
    const made = await draft();
    await campaigns.send(c.shop, made.id);
    await finished(made.id);
    const logs = await db.emailLog.findMany({
      where: { campaign_id: made.id },
      orderBy: { id: 'asc' },
    });
    const states = ['DELIVERED', 'DELIVERED', 'BOUNCED', 'COMPLAINED'] as const;
    for (const [i, log] of logs.entries()) {
      await db.emailLog.update({
        where: { id: log.id },
        data: { status: states[i] },
      });
    }
    const report = await reports.campaign(c.shop, made.id);
    expect(report).toMatchObject({
      recipients: 4,
      sent: 4,
      delivered: 3,
      sent_not_delivered: 1,
      bounced: 1,
      complained: 1,
      cost_poisha: 0,
    });
    const listed = await campaigns.recipients(c.shop, made.id, {});
    expect(listed.items.map((r) => r.email).sort()).toEqual([
      'a@example.test',
      'b@example.test',
      'c@example.test',
      'd@example.test',
    ]);
    expect(listed.items.map((r) => r.delivery_status).sort()).toEqual([
      'DELIVERED',
      'DELIVERED',
      'DELIVERED',
      'UNDELIVERED',
    ]);
    // an SMS campaign's report is unchanged in shape
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text',
      body: 'ঈদ',
    });
    expect(await reports.campaign(c.shop, text.id)).toMatchObject({
      bounced: 0,
      complained: 0,
    });
  });

  // ------------------------------------------------- pacing and fairness

  it('[BE-ECAMP-150] {CampaignRunnerService.processRun} (happy-path) with a queue a run hands over after each batch, so another shop’s run gets its turn, and carries on from where it stopped', async () => {
    for (let i = 0; i < 5; i += 1) await person(`p${i}@example.test`);
    const made = await draft();
    jest.spyOn(config, 'emailCampaignBatch', 'get').mockReturnValue(2);
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    const enqueue = jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    await db.campaign.update({
      where: { id: made.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    const run = (await runner.startRun(made.id))!;
    enqueue.mockClear();
    // with a queue each mail goes to the campaign mail queue, never the transactional one
    const mailJobs = () =>
      enqueue.mock.calls.filter(([name]) => name === 'email.campaign');
    expect(await runner.processRun(run.id)).toEqual({ result: 'yielded' });
    expect(mailJobs()).toHaveLength(2);
    expect(
      enqueue.mock.calls.some(([name]) => name === 'email.transactional'),
    ).toBe(false);
    expect(enqueue).toHaveBeenCalledWith(
      'campaign.expand',
      'campaign.expand',
      { run_id: run.id },
      expect.objectContaining({ delayMs: EMAIL_YIELD_MS }),
    );
    expect(
      (await db.campaignRun.findUniqueOrThrow({ where: { id: run.id } }))
        .status,
    ).toBe('EXPANDING');
    expect(await runner.processRun(run.id)).toEqual({ result: 'yielded' });
    expect(mailJobs()).toHaveLength(4);
    expect(await runner.processRun(run.id)).toEqual({ result: 'completed' });
    expect(mailJobs()).toHaveLength(5);
    expect(
      new Set(
        mailJobs().map(
          ([, , data]) => (data as { message: { to: string } }).message.to,
        ),
      ).size,
    ).toBe(5);
  });

  it('[BE-ECAMP-151] {CampaignRunnerService.processRun} (happy-path) a shop sends at most its hourly allowance of campaign emails; the run waits, then carries on, and another shop is not held up', async () => {
    for (let i = 0; i < 4; i += 1) await person(`p${i}@example.test`);
    const made = await draft();
    jest.spyOn(config, 'emailCampaignMaxPerHour', 'get').mockReturnValue(3);
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    const enqueue = jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    await db.campaign.update({
      where: { id: made.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    const run = (await runner.startRun(made.id))!;
    enqueue.mockClear();
    const mailJobs = () =>
      enqueue.mock.calls.filter(([name]) => name === 'email.campaign');
    expect(await runner.processRun(run.id)).toEqual({ result: 'waiting' });
    expect(mailJobs()).toHaveLength(3);
    expect(enqueue).toHaveBeenCalledWith(
      'campaign.expand',
      'campaign.expand',
      { run_id: run.id },
      expect.objectContaining({ delayMs: EMAIL_WAIT_MS }),
    );
    // an hour later the allowance is free again
    await db.campaignRecipient.updateMany({
      where: { campaign_id: made.id },
      data: { created_at: new Date(Date.now() - 2 * 3_600_000) },
    });
    expect(await runner.processRun(run.id)).toEqual({ result: 'completed' });
    expect(mailJobs()).toHaveLength(4);
  });

  it('[BE-ECAMP-152] {CampaignRunnerService.processRun} (failure) without an email provider the run stops before it sends anything, and says so', async () => {
    await person('ann@example.test');
    const made = await draft();
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await db.campaign.update({
      where: { id: made.id },
      data: { status: 'SCHEDULED', next_run_at: new Date(Date.now() - 1000) },
    });
    await runner.startRun(made.id);
    const run = await db.campaignRun.findFirstOrThrow({
      where: { campaign_id: made.id },
    });
    expect(run.status).toBe('STOPPED');
    expect(run.error).toBe("Your plan doesn't include email messaging.");
    expect(mail.sent).toHaveLength(0);
  });

  // ------------------------------------------------------------ permissions

  it('[BE-ECAMP-160] {CampaignService.assertCanSend} (failure) sending an email campaign needs "Send email campaigns" and an SMS campaign "Send campaigns": each permission works for its own channel only', async () => {
    await person('ann@example.test');
    const email = await draft();
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text',
      body: 'ঈদ',
    });
    const smsSender = await as(['campaigns.view', 'campaigns.send']);
    const mailSender = await as(['campaigns.view', 'campaigns.send_email']);

    for (const action of ['send', 'pause', 'resume', 'cancel']) {
      const refused = await smsSender.post(
        `/consumer/campaigns/${email.id}/${action}`,
      );
      expect(refused.status).toBe(403);
      expect(refused.body.message).toBe(
        'You need the Send email campaigns permission for an email campaign.',
      );
      const refusedText = await mailSender.post(
        `/consumer/campaigns/${text.id}/${action}`,
      );
      expect(refusedText.status).toBe(403);
      expect(refusedText.body.message).toBe(
        'You need the Send campaigns permission for an SMS campaign.',
      );
    }
    expect(
      (
        await smsSender.post(`/consumer/campaigns/${email.id}/test-send`, {
          email: 'o@s.test',
          idempotency_key: 'key-00000009',
        })
      ).status,
    ).toBe(403);
    // a missing campaign is a 404 whatever the permission
    expect(
      (await smsSender.post('/consumer/campaigns/999999/send')).status,
    ).toBe(404);

    // existing roles with campaigns.send keep sending SMS; the email sender sends email
    await c.topUp(10_000);
    await person('x@example.test');
    expect(
      (await smsSender.post(`/consumer/campaigns/${text.id}/send`)).status,
    ).toBe(200);
    expect(
      (await mailSender.post(`/consumer/campaigns/${email.id}/send`)).status,
    ).toBe(200);
    await finished(email.id);
    expect(mail.sent.length).toBeGreaterThan(0);
  });

  it('[BE-ECAMP-161] (failure) without the plan’s email feature a role holding "Send email campaigns" is refused at the door', async () => {
    const email = await draft();
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.email' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const mailSender = await as(['campaigns.view', 'campaigns.send_email']);
    const response = await mailSender.post(
      `/consumer/campaigns/${email.id}/send`,
    );
    expect(response.status).toBe(403);
    expect(response.body.message).toBe(
      "Your plan doesn't include email messaging.",
    );
  });

  it('[BE-ECAMP-170] (happy-path) an email-only plan (email and campaigns, no SMS) reaches campaigns and templates, makes and sends an email campaign, and an SMS campaign is refused in the plan’s words', async () => {
    // made while the plan still had SMS: the plan then loses it
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text',
      body: 'ঈদ',
    });
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.sms' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const user = await as([
      'messaging.view',
      'campaigns.view',
      'campaigns.create',
      'campaigns.send_email',
    ]);
    expect((await user.get('/consumer/campaigns')).status).toBe(200);
    expect((await user.get('/consumer/campaigns/meta')).status).toBe(200);
    expect((await user.get('/consumer/audiences')).status).toBe(200);
    expect((await user.get('/consumer/automations')).status).toBe(200);
    expect((await user.get('/consumer/messaging/templates')).status).toBe(200);
    await person('ann@example.test');
    const made = await user.post('/consumer/campaigns', {
      name: 'Email only',
      channel: 'EMAIL',
      subject: 'Eid at {shop_name}',
      body: BODY,
    });
    expect(made.status).toBe(201);
    const sent = await user.post(`/consumer/campaigns/${made.body.id}/send`);
    expect(sent.status).toBe(200);
    const run = await finished(made.body.id);
    expect(run).toMatchObject({ status: 'COMPLETED', accepted: 1 });
    expect(mail.sent).toHaveLength(1);
    expect(sms.sent).toHaveLength(0);
    // SMS is not in this plan: an SMS campaign cannot be sent
    const sender = await as(['campaigns.view', 'campaigns.send']);
    const refused = await sender.post(`/consumer/campaigns/${text.id}/send`);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      "Your plan doesn't include SMS messaging.",
    );
  });
  it('[BE-ECAMP-171] {CampaignService.create} {CampaignService.update} (failure) on a plan without SMS an SMS campaign draft cannot be created or saved (in the plan’s words, over HTTP too); an email draft still can', async () => {
    const text = await campaigns.create(c.shop, c.manager.id, {
      name: 'Text before',
      body: 'ঈদ',
    });
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'messaging.sms' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const refusal = "Your plan doesn't include SMS messaging.";
    await expect(
      campaigns.create(c.shop, c.manager.id, { name: 'Text', body: 'ঈদ' }),
    ).rejects.toThrow(refusal);
    // the channel is SMS when none is given
    await expect(
      campaigns.create(c.shop, c.manager.id, {
        name: 'Text',
        channel: 'SMS',
        body: 'ঈদ',
      }),
    ).rejects.toThrow(refusal);
    await expect(
      campaigns.update(c.shop, text.id, { name: 'Renamed' }),
    ).rejects.toThrow(refusal);
    const user = await as(['campaigns.view', 'campaigns.create']);
    const made = await user.post('/consumer/campaigns', {
      name: 'Text over HTTP',
      body: 'ঈদ',
    });
    expect(made.status).toBe(403);
    expect(made.body.message).toBe(refusal);
    const saved = await user.patch(`/consumer/campaigns/${text.id}`, {
      name: 'Renamed',
    });
    expect(saved.status).toBe(403);
    expect(saved.body.message).toBe(refusal);
    expect(await db.campaign.count({ where: { consumer_id: c.shop } })).toBe(1);
    expect((await draft()).channel).toBe('EMAIL');
  });
});
