import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ConfigService } from '../../src/config/config.service';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { OnlineOrderStockService } from '../../src/consumer/sales/online-order-stock.service';
import { signStoreHost } from '../../src/store/store-host';
import { PaymentGatewaysService } from '../../src/store/payments/payment-gateways.service';
import { PaymentPipelineService } from '../../src/store/payments/payment-pipeline.service';
import { StorePublicService } from '../../src/store/store-public.service';
import { StoreService } from '../../src/store/store.service';
import { CampaignReportService } from '../../src/store/tracking/campaign-report.service';
import { ConversionQueueService } from '../../src/store/tracking/conversion-queue.service';
import {
  CONVERSION_MAX_AGE_MS,
  ConversionRetryError,
  ConversionSenderService,
} from '../../src/store/tracking/conversion-sender.service';
import { sha256 } from '../../src/store/tracking/meta-capi';
import { purchaseEventId } from '../../src/store/tracking/purchase-event';
import { TrackingSettingsService } from '../../src/store/tracking/tracking-settings.service';
import { toLocalDateString } from '../../src/common/utils/business-time.util';
import {
  createBatch,
  createCategory,
  createTenant,
  createVariant,
  seedPermissionCatalog,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';
import { startSslcommerzMock } from '../payment-mocks/sslcommerz-mock';
import { startMetaMock } from '../tracking-mocks/meta-mock';

const TOKEN = 'EAAGSECRETtoken0123456789abcdefXYZ9';
const PIXEL = '123456789012345';
const SSL_PASSWD = 'ssl-pass-SECRET-5511';
const UA = 'Mozilla/5.0 (test shopper)';

describe('online store tracking and attribution (real Postgres, Meta mock)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let meta: Awaited<ReturnType<typeof startMetaMock>>;
  let ssl: Awaited<ReturnType<typeof startSslcommerzMock>>;
  let settings: TrackingSettingsService;
  let queue: ConversionQueueService;
  let sender: ConversionSenderService;
  let reports: CampaignReportService;
  let gateways: PaymentGatewaysService;
  let pipeline: PaymentPipelineService;
  let stock: OnlineOrderStockService;
  let publicStore: StorePublicService;
  let config: ConfigService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    meta = await startMetaMock();
    ssl = await startSslcommerzMock({ store_passwd: SSL_PASSWD, ipn: 'off' });
    process.env.META_GRAPH_URL = meta.origin;
    process.env.SSLCOMMERZ_SANDBOX_URL = ssl.origin;
    context = await createTestApp();
    app = context.app;
    const port = (app.getHttpServer().address() as { port: number }).port;
    process.env.PUBLIC_API_URL = `http://127.0.0.1:${port}`;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    settings = get(TrackingSettingsService);
    queue = get(ConversionQueueService);
    sender = get(ConversionSenderService);
    reports = get(CampaignReportService);
    gateways = get(PaymentGatewaysService);
    pipeline = get(PaymentPipelineService);
    stock = get(OnlineOrderStockService);
    publicStore = get(StorePublicService);
    config = get(ConfigService);
    secret = config.storeInternalSecret;
  });
  // A failed beforeAll leaves some of these unset; every one still has to be closed or Jest never exits (open mock servers)
  afterAll(async () => {
    try {
      await context?.app.close();
    } finally {
      await meta?.close();
      await ssl?.close();
      delete process.env.META_GRAPH_URL;
      delete process.env.SSLCOMMERZ_SANDBOX_URL;
      delete process.env.PUBLIC_API_URL;
      await disconnect();
    }
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
    meta.received.length = 0;
    meta.state.failNext = 0;
    meta.state.calls = 0;
    ssl.sessions.clear();
    ssl.byTran.clear();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    process.env.META_GRAPH_URL = meta.origin;
    expect(await findViolations(db)).toEqual([]);
  });

  // ---------------------------------------------------------------- fixtures

  async function shop() {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    n += 1;
    const permissions = await db.permission.findMany({ select: { id: true } });
    const plan = await db.plan.create({
      data: {
        name: `Tracking plan ${n}`,
        price: 10,
        permissions: {
          create: permissions.map((p) => ({ permission_id: p.id })),
        },
        features: {
          create: [
            { feature_key: 'online_store' },
            { feature_key: 'online_store.payment_gateways' },
          ],
        },
      },
    });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    await get(ConsumerService).update(id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await get(StoreService).publish(id);
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: id, is_online: true },
    });
    const category = await createCategory(db, {
      consumer_id: id,
      name: `Cat ${n}`,
    });
    await db.categoryWeb.create({
      data: { consumer_id: id, category_id: category.id, slug: `cat-${n}` },
    });
    const product = await db.product.create({
      data: {
        consumer_id: id,
        name: 'Classic Tee',
        code: `TRK${n}`,
        category_id: category.id,
        tax: 0,
        tax_method: 'EXCLUSIVE',
      },
    });
    const variant = await createVariant(db, tenant, {
      product_id: product.id,
      name: 'M',
      regular_price: 500,
      wholesale_price: 1,
      is_default: true,
    });
    const batch = await createBatch(db, tenant, {
      variant_id: variant.id,
      branch_id: online.id,
      quantity: 50,
      cost_price: 300,
    });
    await db.productWeb.create({
      data: {
        consumer_id: id,
        product_id: product.id,
        slug: 'tee',
        is_published: true,
        published_at: new Date(),
      },
    });
    return {
      tenant,
      id,
      host: `${tenant.consumer.subdomain}.localhost`,
      branchId: online.id,
      variantId: variant.id,
      batchId: batch.id,
      actor: { userId: tenant.adminUser.id, ip: null },
    };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  const metaOn = (s: Shop, over: Record<string, unknown> = {}) =>
    settings.update(
      s.id,
      {
        meta_enabled: true,
        meta_pixel_id: PIXEL,
        capi_token: TOKEN,
        ...over,
      },
      s.actor,
    );

  const signed = (host: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    return {
      'X-Store-Host': host,
      'X-Store-Timestamp': String(timestamp),
      'X-Store-Signature': signStoreHost(host, timestamp, secret),
    };
  };
  const address = () => {
    visitor += 1;
    return `203.0.${Math.floor(visitor / 250)}.${visitor % 250}`;
  };
  const nextPhone = () => {
    n += 1;
    return `0171${String(3000000 + n).slice(-7)}`;
  };
  const orderBody = (s: Shop, over: Record<string, unknown> = {}) => {
    n += 1;
    return {
      idempotency_key: `trk-${String(n).padStart(6, '0')}-abcdefghij`,
      items: [{ variant_id: s.variantId, qty: 2 }],
      customer: {
        name: 'Rina  Akter',
        phone: nextPhone(),
        email: 'Rina@Example.com',
      },
      address: { line: 'House 5, Road 3, Dhanmondi', area: 'INSIDE_DHAKA' },
      payment_method: 'COD',
      consent: { terms: true, tracking: true },
      tracking: {
        utm_source: 'Facebook',
        utm_medium: 'paid',
        utm_campaign: 'eid-sale',
        fbclid: 'IwAR-click',
        fbp: 'fb.1.1700000000000.111',
        fbc: 'fb.1.1700000000000.IwAR-click',
        gclid: 'g-click',
        landing_path: '/products/tee',
      },
      ...over,
    };
  };
  const post = (s: Shop, path: string, body: object, ip = address()) =>
    request(app.getHttpServer())
      .post(`/api/v1/public/store${path}`)
      .set('Host', 'localhost')
      .set(signed(s.host))
      .set('X-Store-Origin', `http://${s.host}:3003`)
      .set('X-Forwarded-For', ip)
      .set('X-Visitor-User-Agent', UA)
      .send(body);

  async function placeOrder(s: Shop, over: Record<string, unknown> = {}) {
    const body = orderBody(s, over);
    const ip = address();
    const response = await post(s, '/orders', body, ip);
    expect(response.status).toBe(201);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: s.id, sale_number: response.body.order_number },
      include: { online_order_meta: true, conversion_event: true },
    });
    return { response, sale, body, ip };
  }
  const events = (saleId: number) =>
    db.outboxEvent.findMany({
      where: { idempotency_key: `conversion.purchase:${saleId}` },
    });
  const rowOf = (saleId: number) =>
    db.conversionEvent.findUniqueOrThrow({ where: { sale_id: saleId } });
  const sendFor = async (
    s: Shop,
    saleId: number,
    options: { lastAttempt?: boolean; now?: Date } = {},
  ) =>
    sender.send(s.id, (await rowOf(saleId)).id, {
      lastAttempt: options.lastAttempt ?? false,
      now: options.now,
    });
  const status = (s: Shop, saleId: number, to: string) =>
    api(app)
      .as(s.tenant.adminUser)
      .patch(`/consumer/sales/online-orders/${saleId}/status`, { status: to });

  // ---------------------------------------------------------------- settings

  it('[BE-TRK-001] {TrackingSettingsService.update} {TrackingSettingsService.get} the access token is sealed, write-only and out of the audit', async () => {
    const s = await shop();
    const saved = await metaOn(s, {
      ga4_enabled: true,
      ga4_measurement_id: 'G-ABC123XYZ',
    });
    expect(saved).toMatchObject({
      meta_enabled: true,
      meta_pixel_id: PIXEL,
      capi_token_set: true,
      capi_token_hint: '••••XYZ9',
      ga4_enabled: true,
      ga4_measurement_id: 'G-ABC123XYZ',
      encryption_ready: true,
    });
    const row = await db.storeTrackingSetting.findUniqueOrThrow({
      where: { consumer_id: s.id },
    });
    expect(row.capi_token_enc).toMatch(/^v1\./);
    expect(row.capi_token_enc).not.toContain(TOKEN);
    const audit = await db.storeAuditLog.findMany({
      where: { consumer_id: s.id, action: 'tracking.updated' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].diff).toMatchObject({
      changed: expect.arrayContaining(['meta_pixel_id', 'capi_token']),
    });
    for (const text of [
      JSON.stringify(saved),
      JSON.stringify(audit.map((a) => a.diff)),
      JSON.stringify(await settings.get(s.id)),
    ]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(row.capi_token_enc);
    }
    // A blank box keeps the token; a new Pixel drops it, as it belonged to the old one
    await settings.update(s.id, { meta_test_event_code: 'TEST42' }, s.actor);
    expect((await settings.get(s.id)).capi_token_set).toBe(true);
    await settings.update(s.id, { meta_pixel_id: '999999999999' }, s.actor);
    expect(await settings.get(s.id)).toMatchObject({
      capi_token_set: false,
      capi_token_hint: null,
    });
    await metaOn(s);
    await settings.update(s.id, { remove_capi_token: true }, s.actor);
    expect((await settings.get(s.id)).capi_token_set).toBe(false);
  });

  it('[BE-TRK-002] {TrackingSettingsService.update} a switch needs its ID, and a server without a key refuses to save a token', async () => {
    const s = await shop();
    await expect(
      settings.update(s.id, { meta_enabled: true }, s.actor),
    ).rejects.toThrow('Enter your Pixel ID before turning Meta on.');
    await expect(
      settings.update(s.id, { ga4_enabled: true }, s.actor),
    ).rejects.toThrow(
      'Enter your Measurement ID before turning Google Analytics on.',
    );
    jest.spyOn(config, 'paymentEncryptionKey', 'get').mockReturnValue('');
    await expect(metaOn(s)).rejects.toMatchObject({ status: 503 });
    expect((await settings.get(s.id)).encryption_ready).toBe(false);
    expect(
      await db.storeTrackingSetting.count({ where: { consumer_id: s.id } }),
    ).toBe(0);
  });

  it('[BE-TRK-003] over HTTP: plan feature, marketing permission to read, the Gateway keys permission to change, plain validation messages and no token in the answer', async () => {
    const s = await shop();
    const owner = api(app).as(s.tenant.adminUser);
    const saved = await owner.patch('/consumer/store/tracking', {
      meta_enabled: true,
      meta_pixel_id: PIXEL,
      capi_token: TOKEN,
      ga4_measurement_id: 'g-abc123xyz',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.ga4_measurement_id).toBe('G-ABC123XYZ');
    expect(JSON.stringify(saved.body)).not.toContain(TOKEN);

    for (const [body, message] of [
      [
        { meta_pixel_id: "1'; alert(1)//" },
        'The Pixel ID is the number from Events Manager (5 to 20 digits)',
      ],
      [
        { ga4_measurement_id: 'UA-1' },
        'The Measurement ID looks like G-ABC1234567',
      ],
      [
        { capi_token: 'short' },
        'Paste the whole access token from Events Manager (no spaces, up to 512 characters)',
      ],
    ] as const) {
      const refused = await owner.patch('/consumer/store/tracking', body);
      expect(refused.status).toBe(400);
      expect(refused.body.message).toContain(message);
      expect(JSON.stringify(refused.body)).not.toContain('short');
    }

    // Marketing alone reads the settings and the report but cannot change them
    const marketing = await db.permission.findMany({
      where: {
        action: { in: ['online_store.view', 'online_store.marketing'] },
      },
    });
    const role = await db.role.create({
      data: {
        consumer_id: s.id,
        name: 'Marketer',
        permissions: {
          create: marketing.map((p) => ({ permission_id: p.id })),
        },
      },
    });
    const user = await db.user.update({
      where: { id: s.tenant.adminUser.id },
      data: { role_id: role.id },
    });
    const limited = api(app).as(user);
    expect((await limited.get('/consumer/store/tracking')).status).toBe(200);
    expect(
      (
        await limited.get(
          '/consumer/store/tracking/campaigns?from=2026-11-01&to=2026-11-30',
        )
      ).status,
    ).toBe(200);
    expect(
      (await limited.patch('/consumer/store/tracking', { ga4_enabled: true }))
        .status,
    ).toBe(403);

    // Without the plan feature the routes are closed, whatever the permissions say
    const closed = await shop();
    const bare = await db.plan.create({
      data: { name: 'Bare plan', price: 1 },
    });
    await context.moduleRef
      .get(ConsumerService, { strict: false })
      .update(closed.id, { plan_id: bare.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    expect(
      (
        await api(app)
          .as(closed.tenant.adminUser)
          .get('/consumer/store/tracking')
      ).status,
    ).toBe(403);
  });

  it('[BE-TRK-004] the public site gets the tag ids only while they are on, live and not a preview; never the token', async () => {
    const s = await shop();
    expect((await publicStore.resolve(s.host)).tracking).toBeNull();
    await metaOn(s);
    const resolved = await publicStore.resolve(s.host);
    expect(resolved.tracking).toEqual({
      meta_pixel_id: PIXEL,
      ga4_measurement_id: null,
    });
    expect(JSON.stringify(resolved)).not.toContain(TOKEN);
    await settings.update(s.id, { meta_enabled: false }, s.actor);
    expect((await publicStore.resolve(s.host)).tracking).toBeNull();
    await settings.update(
      s.id,
      { ga4_enabled: true, ga4_measurement_id: 'G-ABC123XYZ' },
      s.actor,
    );
    expect((await publicStore.resolve(s.host)).tracking).toEqual({
      meta_pixel_id: null,
      ga4_measurement_id: 'G-ABC123XYZ',
    });
    await db.store.update({
      where: { consumer_id: s.id },
      data: { status: 'DRAFT' },
    });
    expect((await publicStore.resolve(s.host)).tracking).toBeNull();
  });

  // ---------------------------------------------------------------- orders and sending

  it('[BE-TRK-010] {ConversionQueueService.enabled} {ConversionQueueService.record} a consented web order keeps its campaign, queues one Purchase with the server total and survives a retry of the order', async () => {
    const s = await shop();
    await metaOn(s);
    const { response, sale, body, ip } = await placeOrder(s);
    expect(sale.online_order_meta).toMatchObject({
      utm_source: 'Facebook',
      utm_campaign: 'eid-sale',
      fbclid: 'IwAR-click',
      fbp: 'fb.1.1700000000000.111',
      gclid: 'g-click',
      landing_path: '/products/tee',
      consent: expect.objectContaining({ tracking: true }),
    });
    expect(response.body.purchase_event_id).toBe(
      purchaseEventId(s.id, sale.id),
    );
    expect(sale.conversion_event).toMatchObject({
      status: 'PENDING',
      event_id: response.body.purchase_event_id,
      client_ip: ip,
      client_user_agent: UA,
      source_url: `http://${s.host}:3003/checkout`,
    });
    expect(Number(sale.conversion_event!.value)).toBe(
      Number(sale.total_amount),
    );
    const [event] = await events(sale.id);
    expect(event).toMatchObject({
      event_type: 'conversion.purchase',
      payload: {
        sale_id: sale.id,
        conversion_id: sale.conversion_event!.id,
      },
    });
    expect(JSON.stringify(event.payload)).not.toContain('017');

    const again = await post(s, '/orders', body);
    expect(again.status).toBe(200);
    expect(again.body.purchase_event_id).toBe(response.body.purchase_event_id);
    expect(await db.conversionEvent.count()).toBe(1);
    expect(await events(sale.id)).toHaveLength(1);
  });

  it('[BE-TRK-011] without consent nothing is queued and no ad identifier is kept; campaign labels still are', async () => {
    const s = await shop();
    await metaOn(s);
    const { sale } = await placeOrder(s, { consent: { terms: true } });
    expect(sale.online_order_meta).toMatchObject({
      utm_campaign: 'eid-sale',
      fbclid: null,
      fbc: null,
      fbp: null,
      gclid: null,
    });
    expect(sale.conversion_event).toBeNull();
    expect(await events(sale.id)).toHaveLength(0);
  });

  it('[BE-TRK-012] no Purchase is queued without a token, with Meta off or in a shop that only uses GA4', async () => {
    const s = await shop();
    expect(await queue.enabled(db, s.id)).toBe(false);
    await settings.update(
      s.id,
      { meta_enabled: true, meta_pixel_id: PIXEL },
      s.actor,
    );
    const first = await placeOrder(s);
    expect(first.sale.conversion_event).toBeNull();
    await metaOn(s, { meta_enabled: false });
    const second = await placeOrder(s);
    expect(second.sale.conversion_event).toBeNull();
    expect(meta.state.calls).toBe(0);
  });

  it('[BE-TRK-020] {ConversionSenderService.send} the event Meta receives has the same id, the order total, hashed customer details and the token only in the body; it is sent once', async () => {
    const s = await shop();
    await metaOn(s, { meta_test_event_code: 'TEST42' });
    const { sale, response, body, ip } = await placeOrder(s);
    expect(await sendFor(s, sale.id)).toEqual({ status: 'SENT' });
    expect(meta.received).toHaveLength(1);
    const [call] = meta.received;
    expect(call).toMatchObject({
      pixelId: PIXEL,
      accessToken: TOKEN,
      testEventCode: 'TEST42',
      url: `/${PIXEL}/events`,
    });
    const [event] = call.events;
    expect(event).toMatchObject({
      event_name: 'Purchase',
      event_id: response.body.purchase_event_id,
      action_source: 'website',
      event_source_url: `http://${s.host}:3003/checkout`,
    });
    expect(event.custom_data).toMatchObject({
      currency: 'BDT',
      value: Number(sale.total_amount),
      order_id: sale.sale_number,
      content_ids: [String(s.variantId)],
      num_items: 2,
    });
    expect(event.custom_data.value).toBe(Number(response.body.total));
    expect(event.user_data).toMatchObject({
      ph: [sha256(`88${body.customer.phone}`)],
      em: [sha256('rina@example.com')],
      fn: [sha256('rina')],
      ln: [sha256('akter')],
      country: [sha256('bd')],
      client_ip_address: ip,
      client_user_agent: UA,
      fbp: 'fb.1.1700000000000.111',
      fbc: 'fb.1.1700000000000.IwAR-click',
    });
    const text = JSON.stringify(event);
    expect(text).not.toContain(body.customer.phone);
    expect(text.toLowerCase()).not.toContain('rina');
    expect(text).not.toContain('Dhanmondi');

    const row = await rowOf(sale.id);
    expect(row).toMatchObject({
      status: 'SENT',
      attempts: 1,
      client_ip: null,
      client_user_agent: null,
      last_error: null,
    });
    expect(row.sent_at).not.toBeNull();
    // The same job delivered again sends nothing
    expect(await sendFor(s, sale.id)).toEqual({ status: 'SENT' });
    expect(meta.state.calls).toBe(1);
    expect((await settings.get(s.id)).recent_events).toEqual([
      expect.objectContaining({
        order_number: sale.sale_number,
        status: 'SENT',
      }),
    ]);
  });

  it('[BE-TRK-021] {ConversionSenderService.send} a Meta outage is retried and then delivered with the same event id', async () => {
    const s = await shop();
    await metaOn(s);
    const { sale, ip } = await placeOrder(s);
    meta.state.failNext = 1;
    await expect(sendFor(s, sale.id)).rejects.toBeInstanceOf(
      ConversionRetryError,
    );
    expect(await rowOf(sale.id)).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      client_ip: ip,
    });
    expect(await sendFor(s, sale.id)).toEqual({ status: 'SENT' });
    expect(meta.received[0].events[0].event_id).toBe(
      (await rowOf(sale.id)).event_id,
    );
    expect((await rowOf(sale.id)).attempts).toBe(2);
  });

  it('[BE-TRK-022] {ConversionSenderService.send} the last attempt and a refused token end as FAILED without keeping the token or visitor data', async () => {
    const s = await shop();
    await metaOn(s);
    const first = await placeOrder(s);
    meta.state.failNext = 1;
    expect(
      await sendFor(s, first.sale.id, { lastAttempt: true }),
    ).toMatchObject({ status: 'FAILED' });

    await metaOn(s, { capi_token: `${TOKEN}REVOKED` });
    const second = await placeOrder(s);
    const logs: string[] = [];
    jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((m: unknown) => void logs.push(String(m)));
    expect(await sendFor(s, second.sale.id)).toEqual({
      status: 'FAILED',
      reason: 'Meta refused the access token (code 190).',
    });
    const row = await rowOf(second.sale.id);
    expect(row).toMatchObject({
      status: 'FAILED',
      client_ip: null,
      client_user_agent: null,
    });
    expect(JSON.stringify([row, logs])).not.toContain(TOKEN);
  });

  it('[BE-TRK-023] {ConversionSenderService.send} nothing is sent for a cancelled order, an old event, a switched-off shop, a lost plan, an unreadable token or a server with no Meta address', async () => {
    const s = await shop();
    await metaOn(s);
    const cancelled = await placeOrder(s);
    expect((await status(s, cancelled.sale.id, 'CANCELLED')).status).toBe(200);
    expect(await sendFor(s, cancelled.sale.id)).toMatchObject({
      status: 'SKIPPED',
    });

    const old = await placeOrder(s);
    expect(
      await sendFor(s, old.sale.id, {
        now: new Date(Date.now() + CONVERSION_MAX_AGE_MS + 60_000),
      }),
    ).toMatchObject({ status: 'SKIPPED' });

    const off = await placeOrder(s);
    await settings.update(s.id, { meta_enabled: false }, s.actor);
    expect(await sendFor(s, off.sale.id)).toMatchObject({ status: 'SKIPPED' });

    await settings.update(s.id, { meta_enabled: true }, s.actor);
    const local = await placeOrder(s);
    jest.spyOn(config, 'metaGraphUrl', 'get').mockReturnValue('');
    expect(await sendFor(s, local.sale.id)).toMatchObject({
      status: 'SKIPPED',
      reason: 'This server is not set up to send events to Meta.',
    });
    jest.restoreAllMocks();

    const unreadable = await placeOrder(s);
    await db.storeTrackingSetting.update({
      where: { consumer_id: s.id },
      data: { capi_token_enc: 'v1.a.b.c' },
    });
    expect(await sendFor(s, unreadable.sale.id)).toMatchObject({
      status: 'FAILED',
    });

    await metaOn(s);
    const lost = await placeOrder(s);
    const bare = await db.plan.create({ data: { name: 'Bare', price: 1 } });
    await context.moduleRef
      .get(ConsumerService, { strict: false })
      .update(s.id, { plan_id: bare.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    expect(await sendFor(s, lost.sale.id)).toMatchObject({
      status: 'SKIPPED',
    });
    expect(meta.state.calls).toBe(0);
    expect(await sender.send(s.id + 999, 1, { lastAttempt: false })).toEqual({
      status: 'MISSING',
    });
  });

  it('[BE-TRK-030] {ConversionQueueService.releaseAfterPayment} a gateway order waits for the verified payment, and the IPN and the return together queue one Purchase', async () => {
    const s = await shop();
    await metaOn(s);
    await gateways.saveCredentials(
      s.id,
      'sslcommerz',
      { fields: { store_id: ssl.creds.store_id, store_passwd: SSL_PASSWD } },
      s.actor,
    );
    await gateways.test(s.id, 'sslcommerz', s.actor);
    await gateways.update(s.id, 'sslcommerz', { enabled: true }, s.actor);

    const { sale, response } = await placeOrder(s, {
      payment_method: 'ONLINE',
      payment_gateway: 'sslcommerz',
    });
    expect(sale.conversion_event).toMatchObject({
      status: 'WAITING',
      event_time: null,
    });
    expect(await events(sale.id)).toHaveLength(0);

    const attempt = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    const session = ssl.byTran.get(attempt.id)!;
    const page = await fetch(`${ssl.origin}/pay/${session.key}/done`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'outcome=success',
    });
    const params = Object.fromEntries(
      [...(await page.text()).matchAll(/name="([^"]+)" value="([^"]*)"/g)].map(
        (m) => [m[1], m[2]],
      ),
    );
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: s.id },
    });
    const [returned] = await Promise.all([
      post(s, '/payments/return', {
        gateway: 'sslcommerz',
        attempt: attempt.id,
        params,
      }),
      pipeline.handleIpn('sslcommerz', row.webhook_token, params, null),
    ]);
    await pipeline.settle(attempt.id);
    expect(returned.status).toBe(200);
    expect(returned.body).toMatchObject({
      status: 'PAID',
      purchase_event_id: response.body.purchase_event_id,
    });
    expect(await events(sale.id)).toHaveLength(1);
    expect(await rowOf(sale.id)).toMatchObject({ status: 'PENDING' });
    expect((await rowOf(sale.id)).event_time).not.toBeNull();
    expect(
      await db.$transaction((tx) =>
        queue.releaseAfterPayment(tx, s.id, sale.id),
      ),
    ).toBe(false);
    expect(await sendFor(s, sale.id)).toEqual({ status: 'SENT' });
    expect(meta.received).toHaveLength(1);
    expect(meta.received[0].events[0].custom_data.value).toBe(
      Number(sale.total_amount),
    );
  });

  // ---------------------------------------------------------------- report

  it('[BE-TRK-040] {CampaignReportService.report} counts web orders from Confirmed by campaign and source, takes cancellations and returns off on their day, and costs them from their batches', async () => {
    const s = await shop();
    const today = toLocalDateString(new Date());
    const plain = { consent: { terms: true } };
    const eid = await placeOrder(s, plain);
    const eid2 = await placeOrder(s, plain);
    const click = await placeOrder(s, {
      consent: { terms: true, tracking: true },
      tracking: { gclid: 'only-a-click' },
    });
    const direct = await placeOrder(s, { ...plain, tracking: undefined });
    await placeOrder(s, plain); // stays Pending: never counted
    const total = Number(eid.sale.total_amount); // 2 x 500 + delivery
    const delivery = total - 1000;

    const none = await reports.report(s.id, today, today);
    expect(none.rows).toEqual([]);
    expect(none.totals).toMatchObject({ orders: 0, net_sales: '0.00' });

    for (const { sale } of [eid, eid2, click, direct]) {
      expect((await status(s, sale.id, 'CONFIRMED')).status).toBe(200);
    }
    // Cancelled on the day it was confirmed: it never counted
    expect((await status(s, eid2.sale.id, 'CANCELLED')).status).toBe(200);

    const report = await reports.report(s.id, today, today);
    expect(report.totals).toEqual({
      orders: 3,
      cancelled_orders: 0,
      sales: (total * 3).toFixed(2),
      cancelled: '0.00',
      returned: '0.00',
      net_sales: (total * 3).toFixed(2),
      cost: '1800.00',
      profit: (3 * (1000 - 600)).toFixed(2),
      units_without_cost: 0,
    });
    expect(
      report.rows.map((r) => [r.source, r.campaign, r.orders, r.profit]),
    ).toEqual([
      [null, null, 1, '400.00'],
      ['facebook', 'eid-sale', 1, '400.00'],
      ['google', null, 1, '400.00'],
    ]);
    expect(report.rows[1].medium).toBe('paid');
    expect(delivery).toBeGreaterThan(0);

    // A delivered order returned: the return comes off with the cost of what came back
    for (const next of ['OUT_FOR_DELIVERY', 'DELIVERED']) {
      expect((await status(s, eid.sale.id, next)).status).toBe(200);
    }
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: eid.sale.id },
    });
    await context.moduleRef
      .get(ReturnService, { strict: false })
      .create(s.id, s.tenant.adminUser.id, {
        original_sale_id: eid.sale.id,
        branch_id: s.branchId,
        items: [
          {
            sale_item_id: item.id,
            variant_id: s.variantId,
            quantity: 1,
            batch_id: item.batch_id ?? undefined,
          },
        ],
        payments: [],
      });
    const record = await db.return.findFirstOrThrow({
      where: { original_sale_id: eid.sale.id },
    });
    const value =
      Number(record.total_refund) +
      Number(record.total_exchange) +
      Number(record.due_reduction);
    expect(value).toBeGreaterThan(0);
    const after = await reports.report(s.id, today, today, 'source');
    const facebook = after.rows.find((r) => r.source === 'facebook')!;
    expect(facebook).toMatchObject({
      campaign: null,
      orders: 1,
      sales: total.toFixed(2),
      returned: value.toFixed(2),
      net_sales: (total - value).toFixed(2),
      cost: '300.00',
      profit: (1000 - value - 300).toFixed(2),
    });
  });

  it('[BE-TRK-041] {CampaignReportService.report} an order cancelled on a later day comes off in that day, past days unchanged, and another shop sees none of it', async () => {
    const s = await shop();
    const other = await shop();
    const { sale } = await placeOrder(s, { consent: { terms: true } });
    expect((await status(s, sale.id, 'CONFIRMED')).status).toBe(200);
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    await db.saleRevenuePeriod.updateMany({
      where: { sale_id: sale.id },
      data: { confirmed_at: yesterday },
    });
    await db.sale.update({
      where: { id: sale.id },
      data: { confirmed_at: yesterday },
    });
    await db.$transaction((tx) =>
      stock.changeStatus(tx, s.id, sale.id, s.tenant.adminUser.id, 'CANCELLED'),
    );
    const before = toLocalDateString(yesterday);
    const today = toLocalDateString(new Date());
    const total = Number(sale.total_amount).toFixed(2);

    expect((await reports.report(s.id, before, before)).totals).toMatchObject({
      orders: 1,
      cancelled_orders: 0,
      net_sales: total,
    });
    const now = await reports.report(s.id, today, today);
    expect(now.totals).toMatchObject({
      orders: 0,
      cancelled_orders: 1,
      cancelled: total,
      net_sales: `-${total}`,
      cost: '-600.00',
      profit: '-400.00',
    });
    expect((await reports.report(s.id, before, today)).totals).toMatchObject({
      orders: 1,
      cancelled_orders: 1,
      net_sales: '0.00',
      profit: '0.00',
    });
    expect((await reports.report(other.id, before, today)).rows).toEqual([]);
  });

  it('[BE-TRK-042] {CampaignReportService.report} unknown batch cost is counted apart, and bad dates are plain 400s', async () => {
    const s = await shop();
    const { sale } = await placeOrder(s, { consent: { terms: true } });
    expect((await status(s, sale.id, 'CONFIRMED')).status).toBe(200);
    expect((await status(s, sale.id, 'OUT_FOR_DELIVERY')).status).toBe(200);
    await db.saleItemBatch.updateMany({
      where: { sale_item: { sale_id: sale.id } },
      data: { batch_id: null },
    });
    const today = toLocalDateString(new Date());
    expect((await reports.report(s.id, today, today)).totals).toMatchObject({
      cost: '0.00',
      units_without_cost: 2,
    });
    for (const [from, to, message] of [
      ['2026-02-30', '2026-03-01', 'Choose real dates.'],
      [
        '2026-03-02',
        '2026-03-01',
        'The start date must be before the end date.',
      ],
      ['2024-01-01', '2026-03-01', 'Choose a period of 400 days or less.'],
    ]) {
      await expect(reports.report(s.id, from, to)).rejects.toThrow(message);
    }
    const bad = await api(app)
      .as(s.tenant.adminUser)
      .get('/consumer/store/tracking/campaigns?from=yesterday&to=2026-03-01');
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('Choose the dates as YYYY-MM-DD');
  });
});
