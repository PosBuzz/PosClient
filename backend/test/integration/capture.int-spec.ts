import * as request from 'supertest';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import { QueueService } from '../../src/queue/queue.service';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SmsDeliveryService } from '../../src/sms/sms-delivery.service';
import { SmsService } from '../../src/sms/sms.service';
import {
  createAdmin,
  createTenant,
  seedSmsPrices,
  TEST_PASSWORD,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { authHeaders, getCsrf } from '../helpers/auth';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';

// Staging settings (D-140), set before the app is built: the config reads them when it starts
const STAGING = {
  STAGING_MODE: 'true',
  EMAIL_PROVIDER: 'capture',
  SMS_PROVIDER: 'capture',
  FIXED_OTP_CODE: '12345',
};

describe('staging capture: providers, fixed code and the Message preview routes (real Postgres)', () => {
  const db = getPrisma();
  const saved: Record<string, string | undefined> = {};
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let tenant: Awaited<ReturnType<typeof createTenant>>;
  let sms: SmsService;
  let credit: SmsCreditService;
  let delivery: SmsDeliveryService;
  let queue: QueueService;
  let counter = 0;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(STAGING)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    context = await createTestApp();
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    sms = get(SmsService);
    credit = get(SmsCreditService);
    delivery = get(SmsDeliveryService);
    queue = get(QueueService);
  });
  afterAll(async () => {
    await context.app.close();
    for (const key of Object.keys(STAGING)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    await seedSmsPrices(db);
    tenant = await createTenant(db, { maxBranches: 1 });
  });
  afterEach(() => jest.restoreAllMocks());

  const origin = () => `http://${tenant.consumer.subdomain}.localhost:3000`;
  const post = async (path: string, body: object) => {
    const csrf = await getCsrf(context.app);
    return request(context.app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('Host', 'localhost')
      .set('Origin', origin())
      .set(authHeaders({ csrf }))
      .send(body);
  };
  const login = () =>
    post('/auth/login-user', {
      email: tenant.adminUser.email,
      password: TEST_PASSWORD,
    });
  const confirmEmail = () =>
    db.user.update({
      where: { id: tenant.adminUser.id },
      data: { email_confirmed_at: new Date() },
    });
  const sharedSender = () =>
    db.smsSenderId.create({
      data: { sender: 'PosBuzz', masked: false, shared: true },
    });
  const sendSms = (body: string, to = '01712345678') => {
    jest.spyOn(queue, 'isEnabled').mockReturnValue(false);
    return sms.send({
      consumerId: tenant.consumer.id,
      to,
      body,
      type: 'T',
      idempotencyKey: `cap:${++counter}`,
    });
  };

  it('[BE-CAP-050] {TwoFactorService.startChallenge} (happy-path) the sign-in code is the fixed one, the mail is kept (not sent) with the code in it, and 12345 signs in', async () => {
    await confirmEmail();
    const started = await login();
    expect(started.status).toBe(201);
    expect(started.body).toEqual({
      twoFactorRequired: true,
      challengeId: expect.any(String),
    });
    const kept = await db.capturedMessage.findFirstOrThrow({
      where: { channel: 'EMAIL', recipient: tenant.adminUser.email },
    });
    expect(kept).toMatchObject({
      kind: 'code-login',
      stream: 'transactional',
      from_address: expect.stringContaining('@'),
    });
    expect(kept.body_text).toContain('12345');
    expect(kept.body_html).toContain('12345');
    expect(kept.subject).toBeTruthy();
    // the send log treats it as a successful send, as with Resend
    expect(
      await db.emailLog.findFirstOrThrow({
        where: { to_email: tenant.adminUser.email },
      }),
    ).toMatchObject({ provider: 'capture', status: 'SENT' });

    const verified = await post('/auth/2fa/verify', {
      challengeId: started.body.challengeId,
      code: '12345',
    });
    expect(verified.status).toBe(201);
    const cookies = (
      (verified.headers['set-cookie'] as unknown as string[] | undefined) ?? []
    ).filter((c) => /^(client|admin)_access_token=/.test(c));
    expect(cookies).toHaveLength(1);
  });

  it('[BE-CAP-051] {TwoFactorService.consume} {ChallengeCodeDto} (failure) with the fixed code on, a six-digit guess and a different five-digit code are both refused, and 12345 works once', async () => {
    await confirmEmail();
    const { body } = await login();
    const wrongSix = await post('/auth/2fa/verify', {
      challengeId: body.challengeId,
      code: '654321',
    });
    expect(wrongSix.status).toBe(401);
    expect(wrongSix.body.message).toBe('The code is wrong or has expired.');
    const wrongFive = await post('/auth/2fa/verify', {
      challengeId: body.challengeId,
      code: '12346',
    });
    expect(wrongFive.status).toBe(400);
    expect(String(wrongFive.body.message)).toContain('The code is 6 digits');
    expect(
      (
        await post('/auth/2fa/verify', {
          challengeId: body.challengeId,
          code: '12345',
        })
      ).status,
    ).toBe(201);
    // single use: the same code does not work a second time
    expect(
      (
        await post('/auth/2fa/verify', {
          challengeId: body.challengeId,
          code: '12345',
        })
      ).status,
    ).toBe(401);
  });

  it('[BE-CAP-052] {SmsService.send} (happy-path) an SMS is charged and delivered as in production, and its text is kept with the segments', async () => {
    await sharedSender();
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: 10_000,
      kind: 'TOPUP',
      reference: 'x',
      actorAdminId: null,
    });
    const outcome = await sendSms('Your invoice is ready');
    expect(outcome).toMatchObject({
      status: 'accepted',
      messageStatus: 'SENT',
    });
    const row = await db.smsMessage.findUniqueOrThrow({
      where: { id: BigInt((outcome as { messageId: string }).messageId) },
    });
    expect(row).toMatchObject({
      provider: 'capture',
      sender_id: 'PosBuzz',
      sms_count: 1,
      charged_poisha: 46,
      to_number: '8801712345678',
    });
    expect(row.tracking_id).toMatch(/^cap-trk-/);
    const kept = await db.capturedMessage.findFirstOrThrow({
      where: { channel: 'SMS' },
    });
    expect(kept).toMatchObject({
      recipient: '8801712345678',
      body_text: 'Your invoice is ready',
      from_address: 'PosBuzz',
      kind: 'T',
      provider_message_id: row.tracking_id,
      sms_segments: 1,
      sms_encoding: 'GSM-7',
    });
    // the delivery poll reads "delivered", so the log ends the way production's does
    await delivery.run(new Date(Date.now() + 6 * 60_000));
    expect(
      (await db.smsMessage.findUniqueOrThrow({ where: { id: row.id } }))
        .delivery_status,
    ).toBe('DELIVERED');
  });

  it('[BE-CAP-053] {CaptureAdminService.list} {CaptureAdminService.detail} (happy-path) a super-admin sees the kept mail and SMS, newest first, with the shop and the charge, and can search, filter and open one', async () => {
    await sharedSender();
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: 10_000,
      kind: 'TOPUP',
      reference: 'x',
      actorAdminId: null,
    });
    await confirmEmail();
    await login();
    await sendSms('Eid offer: 20% off today');
    const admin = await createAdmin(db, {}, [AdminPermission.messaging]);
    const http = api(context.app).asAdmin(admin);

    const status = await http.get('/admin/messaging/captured/status');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      enabled: true,
      sms_provider: 'capture',
      email_provider: 'capture',
      retention_days: 30,
    });

    const all = await http.get('/admin/messaging/captured');
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ enabled: true, total: 2, page: 1 });
    expect(all.body.items.map((i: { channel: string }) => i.channel)).toEqual([
      'SMS',
      'EMAIL',
    ]);
    const [smsItem, mailItem] = all.body.items;
    expect(smsItem).toMatchObject({
      recipient: '8801712345678',
      consumer_id: tenant.consumer.id,
      consumer_name: tenant.consumer.company_name,
      sms_segments: 1,
      length: 24,
      charged_poisha: 46,
      preview: 'Eid offer: 20% off today',
    });
    expect(mailItem).toMatchObject({
      recipient: tenant.adminUser.email,
      kind: 'code-login',
    });
    expect(mailItem.preview).toContain('12345');

    const sms = await http.get('/admin/messaging/captured?channel=SMS');
    expect(sms.body.total).toBe(1);
    // the search looks in the recipient, the subject and the text
    const byText = await http.get('/admin/messaging/captured?q=sign-in');
    expect(
      byText.body.items.map((i: { channel: string }) => i.channel),
    ).toEqual(['EMAIL']);
    const byWord = await http.get('/admin/messaging/captured?q=EID%20OFFER');
    expect(
      byWord.body.items.map((i: { channel: string }) => i.channel),
    ).toEqual(['SMS']);
    expect(
      (
        await http.get(
          `/admin/messaging/captured?q=${encodeURIComponent(tenant.adminUser.email)}`,
        )
      ).body.total,
    ).toBe(1);
    expect(
      (await http.get('/admin/messaging/captured?q=nothing-like-this')).body
        .total,
    ).toBe(0);
    const paged = await http.get('/admin/messaging/captured?limit=1&page=2');
    expect(paged.body).toMatchObject({ total: 2, page: 2, limit: 1 });
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.items[0].channel).toBe('EMAIL');

    const detail = await http.get(`/admin/messaging/captured/${mailItem.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: mailItem.id,
      channel: 'EMAIL',
      stream: 'transactional',
    });
    expect(detail.body.body_html).toContain('12345');
    expect(detail.body.body_text).toContain('12345');
    expect((await http.get('/admin/messaging/captured/999999')).status).toBe(
      404,
    );
  });

  it('[BE-CAP-054] {CaptureAdminService.list} {CaptureAdminService.detail} (failure) only a super-admin with the messaging permission may look; bad paging and a bad id are refused', async () => {
    const without = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    const allowed = await createAdmin(db, {}, [AdminPermission.messaging]);
    const http = api(context.app);
    expect(
      (await http.asAdmin(without).get('/admin/messaging/captured')).status,
    ).toBe(403);
    expect(
      (await http.asAdmin(without).get('/admin/messaging/captured/status'))
        .status,
    ).toBe(403);
    expect(
      (await http.as(tenant.adminUser).get('/admin/messaging/captured')).status,
    ).toBe(401);
    expect(
      (await http.anonymous().get('/admin/messaging/captured/1')).status,
    ).toBe(401);
    const asAllowed = http.asAdmin(allowed);
    expect(
      (await asAllowed.get('/admin/messaging/captured?channel=PUSH')).status,
    ).toBe(400);
    expect(
      (await asAllowed.get('/admin/messaging/captured?limit=1000')).status,
    ).toBe(400);
    expect(
      (await asAllowed.get('/admin/messaging/captured?page=0')).status,
    ).toBe(400);
    expect((await asAllowed.get('/admin/messaging/captured/abc')).status).toBe(
      400,
    );
  });
});
