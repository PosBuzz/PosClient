import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { createPromotion, createTenant } from '../factories';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';
import { api } from '../helpers/http';

describe('campaigns over HTTP: permissions, plan feature, validation, one full flow (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let http: ReturnType<typeof api>;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, sms]] });
    boot = {
      app: context.app,
      get: <T>(token: new (...args: never[]) => T) =>
        context.moduleRef.get<T>(token, { strict: false }),
    };
    http = api(context.app);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    sms.reset();
    c = await campaignWorld(db, boot);
  });
  afterEach(() => c.w.check());

  const as = (user: { id: number; email: string }) =>
    http.as({ id: user.id, email: user.email, consumer_id: c.shop });
  const manager = () => as(c.manager);
  const only = async (...perms: string[]) =>
    as(await c.w.tenant.user(perms as never));
  const clearFeatures = () =>
    context.app.get(FEATURE_CACHE, { strict: false }).clear();

  it('[BE-CAMP-400] every campaign route refuses a user without its permission key, and a signed-out caller', async () => {
    const nobody = await only('sales');
    const routes: [string, string, object?][] = [
      ['get', '/consumer/campaigns'],
      ['get', '/consumer/campaigns/meta'],
      ['post', '/consumer/campaigns', { name: 'x', body: 'x' }],
      ['post', '/consumer/campaigns/estimate', {}],
      ['get', '/consumer/audiences'],
      ['post', '/consumer/audiences/preview', { filter: {} }],
      ['post', '/consumer/audiences', { name: 'x', filter: {} }],
      ['get', '/consumer/automations'],
      [
        'post',
        '/consumer/automations',
        { name: 'x', trigger: 'AFTER_SALE', body: 'x' },
      ],
      ['get', '/consumer/promo-codes'],
      ['post', '/consumer/promo-codes', { code: 'ABC', promotion_id: 1 }],
      ['get', '/consumer/campaign-settings'],
      ['put', '/consumer/campaign-settings', {}],
      ['get', '/consumer/campaign-settings/summary'],
      ['get', '/consumer/messaging/templates'],
      ['post', '/consumer/messaging/templates', { name: 'x', body: 'x' }],
    ];
    for (const [method, path, body] of routes) {
      const res = await (
        nobody as never as Record<
          string,
          (p: string, b?: object) => Promise<{ status: number }>
        >
      )[method](path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    const signedOut = await http.anonymous().get('/consumer/campaigns');
    expect(signedOut.status).toBe(401);
  });

  it('[BE-CAMP-401] view, create and send are separate: a viewer reads but cannot change or send; a creator drafts but cannot send', async () => {
    const viewer = await only('campaigns.view');
    const creator = await only('campaigns.create', 'campaigns.view');
    expect((await viewer.get('/consumer/campaigns')).status).toBe(200);
    expect(
      (await viewer.post('/consumer/campaigns', { name: 'x', body: 'ঈদ' }))
        .status,
    ).toBe(403);
    const made = await creator.post('/consumer/campaigns', {
      name: 'Eid',
      body: 'ঈদ',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: number }).id;
    for (const action of ['send', 'pause', 'resume', 'cancel']) {
      expect(
        (await creator.post(`/consumer/campaigns/${id}/${action}`)).status,
      ).toBe(403);
    }
    expect(
      (
        await creator.post(`/consumer/campaigns/${id}/test-send`, {
          phone: '01711223344',
          idempotency_key: 'abcdefgh1',
        })
      ).status,
    ).toBe(403);
    expect((await viewer.get(`/consumer/campaigns/${id}/report`)).status).toBe(
      200,
    );
    expect((await viewer.delete(`/consumer/campaigns/${id}`)).status).toBe(403);
  });

  it('[BE-CAMP-402] templates: anyone with messaging.view reads them; only messaging.templates changes them', async () => {
    const viewer = await only('messaging.view');
    const editor = await only('messaging.templates');
    expect((await viewer.get('/consumer/messaging/templates')).status).toBe(
      200,
    );
    expect(
      (
        await viewer.post('/consumer/messaging/templates', {
          name: 'T',
          body: 'ঈদ',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await editor.post('/consumer/messaging/templates', {
          name: 'T',
          body: 'ঈদ',
        })
      ).status,
    ).toBe(201);
  });

  it('[BE-CAMP-403] a shop whose plan has no campaigns feature is told so, whatever the user may do', async () => {
    await db.planFeature.deleteMany({
      where: { plan_id: c.w.tenant.plan.id, feature_key: 'campaigns' },
    });
    await clearFeatures();
    try {
      const res = await manager().get('/consumer/campaigns');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        statusCode: 403,
        message: "Your plan doesn't include Campaigns.",
      });
      expect((await manager().get('/consumer/promo-codes')).status).toBe(403);
      expect(
        (await manager().get('/consumer/messaging/templates')).status,
      ).toBe(200);
    } finally {
      await db.planFeature.create({
        data: { plan_id: c.w.tenant.plan.id, feature_key: 'campaigns' },
      });
      await clearFeatures();
    }
  });

  it('[BE-CAMP-404] a shop with neither SMS nor email messaging cannot read templates; either one is enough', async () => {
    const plan = c.w.tenant.plan.id;
    const feature = (feature_key: string) => ({
      plan_id: plan,
      feature_key,
    });
    await db.planFeature.deleteMany({
      where: { plan_id: plan, feature_key: 'messaging.sms' },
    });
    await clearFeatures();
    try {
      // email only: allowed
      await db.planFeature.create({ data: feature('messaging.email') });
      await clearFeatures();
      expect(
        (await manager().get('/consumer/messaging/templates')).status,
      ).toBe(200);
      // neither: refused in the plan's words
      await db.planFeature.deleteMany({
        where: { plan_id: plan, feature_key: 'messaging.email' },
      });
      await clearFeatures();
      const res = await manager().get('/consumer/messaging/templates');
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(
        "Your plan doesn't include SMS messaging or Email messaging.",
      );
    } finally {
      await db.planFeature.create({ data: feature('messaging.sms') });
      await clearFeatures();
    }
  });

  it('[BE-CAMP-405] another shop’s campaigns, audiences, automations, codes and templates are 404 over HTTP and unchanged', async () => {
    const theirs = await createTenant(db);
    const campaign = await db.campaign.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'T',
        kind: 'ONE_TIME',
        body: 'x',
      },
    });
    const segment = await db.segment.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'T',
        filter: { mode: 'FILTER' },
      },
    });
    const automation = await db.automation.create({
      data: {
        consumer_id: theirs.consumer.id,
        name: 'T',
        trigger: 'AFTER_SALE',
        body: 'x',
        params: {},
      },
    });
    const promo = await createPromotion(db, theirs);
    const code = await db.promoCode.create({
      data: {
        consumer_id: theirs.consumer.id,
        promotion_id: promo.id,
        code: 'THEIRS',
      },
    });
    const template = await db.messageTemplate.create({
      data: { consumer_id: theirs.consumer.id, name: 'T', body: 'x' },
    });
    const m = manager();
    const attempts: [string, string, object?][] = [
      ['get', `/consumer/campaigns/${campaign.id}`],
      ['patch', `/consumer/campaigns/${campaign.id}`, { body: 'y' }],
      ['delete', `/consumer/campaigns/${campaign.id}`],
      ['post', `/consumer/campaigns/${campaign.id}/send`],
      ['post', `/consumer/campaigns/${campaign.id}/cancel`],
      ['get', `/consumer/campaigns/${campaign.id}/report`],
      ['get', `/consumer/campaigns/${campaign.id}/recipients`],
      ['get', `/consumer/campaigns/${campaign.id}/runs`],
      ['get', `/consumer/audiences/${segment.id}`],
      ['patch', `/consumer/audiences/${segment.id}`, { name: 'Mine' }],
      ['delete', `/consumer/audiences/${segment.id}`],
      ['get', `/consumer/automations/${automation.id}`],
      ['post', `/consumer/automations/${automation.id}/activate`],
      ['get', `/consumer/automations/${automation.id}/occurrences`],
      ['patch', `/consumer/promo-codes/${code.id}`, { active: false }],
      ['delete', `/consumer/promo-codes/${code.id}`],
      ['patch', `/consumer/messaging/templates/${template.id}`, { body: 'y' }],
      ['delete', `/consumer/messaging/templates/${template.id}`],
    ];
    for (const [method, path, body] of attempts) {
      const res = await (
        m as never as Record<
          string,
          (p: string, b?: object) => Promise<{ status: number }>
        >
      )[method](path, body);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    const mine = await m.post('/consumer/campaigns', {
      name: 'Mine',
      body: 'x',
      segment_id: segment.id,
    });
    expect(mine.status).toBe(404);
    expect(
      (await db.campaign.findUniqueOrThrow({ where: { id: campaign.id } }))
        .body,
    ).toBe('x');
    expect(
      (await db.promoCode.findUniqueOrThrow({ where: { id: code.id } })).active,
    ).toBe(true);
  });

  it('[BE-CAMP-406] bad input is a 400 with one readable message in the standard error shape', async () => {
    const m = manager();
    const wrongType = await m.post('/consumer/campaigns', {
      name: 5,
      body: 'x',
    });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
    });
    expect(typeof (wrongType.body as { message: unknown }).message).toBe(
      'string',
    );
    const unknownVar = await m.post('/consumer/campaigns', {
      name: 'A',
      body: 'Hi {nope}',
    });
    expect(unknownVar.body).toMatchObject({
      statusCode: 400,
      message: '{nope} is not a known variable.',
    });
    const badSend = await m.post('/consumer/campaigns/abc/send');
    expect(badSend.status).toBe(400);
    const badAudience = await m.post('/consumer/audiences', {
      name: 'A',
      filter: { sql: 1 },
    });
    expect(badAudience.body).toMatchObject({
      statusCode: 400,
      message: '"sql" is not a rule you can use.',
    });
    const badTrigger = await m.post('/consumer/automations', {
      name: 'A',
      trigger: 'NOPE',
      body: 'x',
    });
    expect(badTrigger.status).toBe(400);
    const badCode = await m.post('/consumer/promo-codes', {
      code: 'a b',
      promotion_id: 1,
    });
    expect(badCode.status).toBe(400);
    const badSettings = await m.put('/consumer/campaign-settings', {
      attribution_days: 500,
    });
    expect(badSettings.status).toBe(400);
  });

  it('[BE-CAMP-407] the promo-code check at the counter needs the sales permission and says plainly what is wrong', async () => {
    const promo = await createPromotion(db, c.w.tenant);
    await db.promoCode.create({
      data: { consumer_id: c.shop, promotion_id: promo.id, code: 'EID20' },
    });
    const cashier = await only('sales');
    const ok = await cashier.post('/consumer/promo-codes/lookup', {
      code: 'eid20',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      code: 'EID20',
      promotion: { id: promo.id },
    });
    const bad = await cashier.post('/consumer/promo-codes/lookup', {
      code: 'NOPE',
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ message: 'That code is not valid.' });
    const noSales = await only('campaigns.view');
    expect(
      (await noSales.post('/consumer/promo-codes/lookup', { code: 'EID20' }))
        .status,
    ).toBe(403);
  });

  it('[BE-CAMP-408] one full flow: build an audience, see the cost, draft, send, and read the results', async () => {
    const m = manager();
    for (let i = 0; i < 3; i += 1) {
      await c.customer({ customer_type: i === 0 ? 'wholesale' : 'regular' });
    }
    await c.topUp(10_000);
    const meta = await m.get('/consumer/campaigns/meta');
    expect(Object.keys(meta.body.variables)).toContain('customer_name');
    const preview = await m.post('/consumer/audiences/preview', {
      filter: { customer_types: ['regular'] },
    });
    expect(preview.body).toEqual({ reachable: 2, opted_out: 0 });
    const audience = await m.post('/consumer/audiences', {
      name: 'Regulars',
      filter: { customer_types: ['regular'] },
    });
    expect(audience.status).toBe(201);
    const estimate = await m.post('/consumer/campaigns/estimate', {
      body: 'ঈদ {customer_name}',
      segment_id: audience.body.id,
    });
    expect(estimate.status).toBe(200);
    expect(estimate.body).toMatchObject({
      audience: { reachable: 2 },
      estimated_total_poisha: 62,
      shortfall_poisha: 0,
    });
    const draft = await m.post('/consumer/campaigns', {
      name: 'Eid',
      body: 'ঈদ {customer_name}',
      segment_id: audience.body.id,
    });
    expect(draft.status).toBe(201);
    const id = draft.body.id as number;
    const sent = await m.post(`/consumer/campaigns/${id}/send`);
    expect(sent.status).toBe(200);
    for (let i = 0; i < 100 && sms.sent.length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(sms.sent).toHaveLength(2);
    for (let i = 0; i < 100; i += 1) {
      const run = await db.campaignRun.findFirst({
        where: { campaign_id: id },
      });
      if (run?.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const report = await m.get(`/consumer/campaigns/${id}/report`);
    expect(report.body).toMatchObject({
      recipients: 2,
      sent: 2,
      cost_poisha: 62,
    });
    const recipients = await m.get(`/consumer/campaigns/${id}/recipients`);
    expect(recipients.body.items).toHaveLength(2);
    const runs = await m.get(`/consumer/campaigns/${id}/runs`);
    expect(runs.body[0]).toMatchObject({ status: 'COMPLETED', accepted: 2 });
    const list = await m.get('/consumer/campaigns');
    expect(list.body[0]).toMatchObject({ name: 'Eid', status: 'COMPLETED' });
    const summary = await m.get('/consumer/campaign-settings/summary');
    expect(summary.body).toMatchObject({ messages: 2, cost_poisha: 62 });
  });

  it('[BE-CAMP-409] the unsubscribe button works when posted from the short link’s own host, and no other route accepts that origin', async () => {
    const links = context.moduleRef.get(
      (await import('../../src/campaigns/short-link.service')).ShortLinkService,
      { strict: false },
    );
    const url = await links.createUnsubscribe(db, {
      consumerId: c.shop,
      phone: '8801711000009',
    });
    const token = url.split('/c/')[1];
    const foreign = { Origin: 'https://short.example' };
    const done = await http
      .anonymous({ headers: foreign })
      .post(`/public/c/${token}/unsubscribe`);
    expect(done.status).toBe(201);
    expect(await db.smsOptOut.count({ where: { consumer_id: c.shop } })).toBe(
      1,
    );
    const refused = await http
      .anonymous({ headers: foreign })
      .get('/consumer/campaigns');
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ message: 'Origin not allowed.' });
  });
});
