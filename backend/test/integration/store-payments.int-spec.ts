import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ConfigService } from '../../src/config/config.service';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { OnlineOrderStockService } from '../../src/consumer/sales/online-order-stock.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { SnsHttp } from '../../src/store/payments/bkash-sns.service';
import { GatewayTokenService } from '../../src/store/payments/gateway-token.service';
import { PaymentGatewaysService } from '../../src/store/payments/payment-gateways.service';
import { PaymentOrdersService } from '../../src/store/payments/payment-orders.service';
import {
  CLOSED_IPN_CHECKS_PER_HOUR,
  PAY_AGAIN_HELD_TEXT,
  PAYMENT_CHECKING_TEXT,
  PAYMENT_UNCONFIRMED_TEXT,
  PaymentPipelineService,
} from '../../src/store/payments/payment-pipeline.service';
import { PaymentRefundService } from '../../src/store/payments/payment-refund.service';
import { signStoreHost } from '../../src/store/store-host';
import { PAY_ORDER_NOT_FOUND } from '../../src/store/store-orders.service';
import { StoreService } from '../../src/store/store.service';
import { purchaseEventId } from '../../src/store/tracking/purchase-event';
import { startBkashMock } from '../payment-mocks/bkash-mock';
import { startSslcommerzMock } from '../payment-mocks/sslcommerz-mock';
import {
  createAdmin,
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
import { snsSigner } from '../helpers/sns';

const SECRET_PASSWD = 'ssl-pass-SECRET-7788';
const BKASH_SECRET = 'bkash-app-secret-SECRET-9911';

describe('online store payments (real Postgres, gateway mocks)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let ssl: Awaited<ReturnType<typeof startSslcommerzMock>>;
  let bkash: Awaited<ReturnType<typeof startBkashMock>>;
  let gateways: PaymentGatewaysService;
  let pipeline: PaymentPipelineService;
  let refunds: PaymentRefundService;
  let orders: PaymentOrdersService;
  let tokens: GatewayTokenService;
  let consumers: ConsumerService;
  let sales: SalesService;
  let returns: ReturnService;
  let config: ConfigService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    ssl = await startSslcommerzMock({
      store_passwd: SECRET_PASSWD,
      ipn: 'off',
    });
    bkash = await startBkashMock({ app_secret: BKASH_SECRET });
    process.env.SSLCOMMERZ_SANDBOX_URL = ssl.origin;
    process.env.BKASH_SANDBOX_URL = bkash.origin;
    context = await createTestApp();
    app = context.app;
    const port = (app.getHttpServer().address() as { port: number }).port;
    process.env.PUBLIC_API_URL = `http://127.0.0.1:${port}`;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    gateways = get(PaymentGatewaysService);
    pipeline = get(PaymentPipelineService);
    refunds = get(PaymentRefundService);
    orders = get(PaymentOrdersService);
    tokens = get(GatewayTokenService);
    consumers = get(ConsumerService);
    sales = get(SalesService);
    returns = get(ReturnService);
    config = get(ConfigService);
    secret = config.storeInternalSecret;
  });
  // A failed beforeAll leaves some of these unset; every one still has to be closed or Jest never exits (open mock servers)
  afterAll(async () => {
    try {
      await context?.app.close();
    } finally {
      await ssl?.close();
      await bkash?.close();
      delete process.env.SSLCOMMERZ_SANDBOX_URL;
      delete process.env.BKASH_SANDBOX_URL;
      delete process.env.PUBLIC_API_URL;
      await disconnect();
    }
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
    ssl.state.ipn = 'off';
    ssl.state.failNext = 0;
    ssl.sessions.clear();
    ssl.byTran.clear();
    bkash.payments.clear();
    bkash.state.failNext = 0;
    bkash.state.grants.length = 0;
    bkash.state.tokens.clear();
    bkash.state.refreshTokens.clear();
    bkash.state.tokenCalls = 0;
    await fetch(`${bkash.origin}/__mock/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ advance_ms: -bkash.clock.offset }),
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
  });

  // ---------------------------------------------------------------- fixtures

  const everyPermission = async () => ({
    create: (await db.permission.findMany({ select: { id: true } })).map(
      (p) => ({ permission_id: p.id }),
    ),
  });
  const clearCache = () =>
    context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();

  async function payShop(
    opts: { gatewayFeature?: boolean | number; storeFeature?: boolean } = {},
  ) {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    n += 1;
    const features: Array<{ feature_key: string; limit_value?: number }> = [];
    if (opts.storeFeature !== false) {
      features.push({ feature_key: 'online_store' });
    }
    if (opts.gatewayFeature !== false) {
      features.push(
        typeof opts.gatewayFeature === 'number'
          ? {
              feature_key: 'online_store.payment_gateways',
              limit_value: opts.gatewayFeature,
            }
          : { feature_key: 'online_store.payment_gateways' },
      );
    }
    const plan = await db.plan.create({
      data: {
        name: `Pay plan ${n}`,
        price: 10,
        permissions: await everyPermission(),
        features: { create: features },
      },
    });
    await consumers.update(id, { plan_id: plan.id });
    await clearCache();
    if (opts.storeFeature !== false) {
      await context.moduleRef.get(StoreService, { strict: false }).publish(id);
    }
    const online = await db.branch.findFirst({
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
        code: `PAY${n}`,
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
    const batch = online
      ? await createBatch(db, tenant, {
          variant_id: variant.id,
          branch_id: online.id,
          quantity: 20,
          cost_price: 40,
        })
      : null;
    await db.productWeb.create({
      data: {
        consumer_id: id,
        product_id: product.id,
        slug: 'tee',
        is_published: true,
        published_at: new Date(),
      },
    });
    const host = `${tenant.consumer.subdomain}.localhost`;
    const actor = { userId: tenant.adminUser.id };
    return {
      tenant,
      id,
      host,
      variantId: variant.id,
      batchId: batch?.id ?? 0,
      branchId: online?.id ?? 0,
      actor,
    };
  }
  type Shop = Awaited<ReturnType<typeof payShop>>;

  const sslFields = () => ({
    store_id: ssl.creds.store_id,
    store_passwd: SECRET_PASSWD,
  });
  const bkashFields = () => ({
    username: bkash.creds.username,
    password: bkash.creds.password,
    app_key: bkash.creds.app_key,
    app_secret: BKASH_SECRET,
  });

  /** Credentials saved, tested and turned on */
  async function turnOn(shop: Shop, slug: 'sslcommerz' | 'bkash') {
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: slug === 'sslcommerz' ? sslFields() : bkashFields() },
      shop.actor,
    );
    expect(await gateways.test(shop.id, slug, shop.actor)).toMatchObject({
      ok: true,
    });
    await gateways.update(shop.id, slug, { enabled: true }, shop.actor);
  }

  const signed = (host: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    return {
      'X-Store-Host': host,
      'X-Store-Timestamp': String(timestamp),
      'X-Store-Signature': signStoreHost(host, timestamp, secret),
    };
  };
  const nextPhone = () => {
    n += 1;
    return `0171${String(2000000 + n).slice(-7)}`;
  };
  const nextKey = () => {
    n += 1;
    return `paykey-${String(n).padStart(6, '0')}-abcdefghij`;
  };
  const address = () => {
    visitor += 1;
    return `198.20.${Math.floor(visitor / 250)}.${visitor % 250}`;
  };
  const ORIGIN = (shop: Shop) => `http://${shop.host}:3003`;

  const orderBody = (shop: Shop, over: Record<string, unknown> = {}) => ({
    idempotency_key: nextKey(),
    items: [{ variant_id: shop.variantId, qty: 2 }],
    customer: { name: 'Rina Akter', phone: nextPhone() },
    address: { line: 'House 5, Road 3, Dhanmondi', area: 'INSIDE_DHAKA' },
    payment_method: 'COD',
    consent: { terms: true },
    ...over,
  });
  const place = (shop: Shop, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/v1/public/store/orders')
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Store-Origin', ORIGIN(shop))
      .set('X-Forwarded-For', address())
      .send(body);
  const publicPost = (shop: Shop, path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/public/store${path}`)
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Store-Origin', ORIGIN(shop))
      .set('X-Forwarded-For', address())
      .send(body);

  /** An online order paid through a gateway, placed over HTTP like the storefront does */
  async function placeOnline(shop: Shop, slug: 'sslcommerz' | 'bkash') {
    const body = orderBody(shop, {
      payment_method: 'ONLINE',
      payment_gateway: slug,
    });
    const response = await place(shop, body);
    expect(response.status).toBe(201);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: response.body.order_number },
      include: { online_order_meta: true },
    });
    const attempt = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    return {
      response,
      sale,
      attempt,
      phone: (body.customer as { phone: string }).phone,
    };
  }

  /** What the customer does on the SSLCommerz page: pays (or fails or cancels) and comes back with the gateway's POST */
  async function sslCustomer(
    attemptId: string,
    outcome: 'success' | 'fail' | 'cancel' = 'success',
  ) {
    const session = ssl.byTran.get(attemptId)!;
    const page = await fetch(`${ssl.origin}/pay/${session.key}/done`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ outcome }).toString(),
    });
    const html = await page.text();
    const fields = Object.fromEntries(
      [...html.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [
        m[1],
        m[2],
      ]),
    );
    return fields as Record<string, string>;
  }
  async function bkashCustomer(
    redirectUrl: string,
    outcome: 'success' | 'failure' | 'cancel' = 'success',
  ) {
    const response = await fetch(`${redirectUrl}/done`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ outcome }).toString(),
    });
    return Object.fromEntries(
      new URL(response.headers.get('location')!).searchParams,
    ) as Record<string, string>;
  }
  const returnTo = (
    shop: Shop,
    gateway: 'sslcommerz' | 'bkash',
    attempt: string,
    params: Record<string, string>,
  ) => publicPost(shop, '/payments/return', { gateway, attempt, params });

  const saleOf = (id: number) =>
    db.sale.findUniqueOrThrow({ where: { id }, include: { payments: true } });
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Timed out waiting');
  };
  const attemptOf = (id: string) =>
    db.paymentAttempt.findUniqueOrThrow({ where: { id } });

  // ---------------------------------------------------------------- credentials and settings

  it('[BE-SPAY-101] {PaymentGatewaysService.saveCredentials} (happy-path) credentials are sealed in the database, only hints come back, and the audit names fields never values', async () => {
    const shop = await payShop();
    const overview = await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: sslFields() },
      shop.actor,
    );
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
    });
    expect(row.credentials_enc).toMatch(/^v1\./);
    expect(row.credentials_enc).not.toContain(SECRET_PASSWD);
    expect(row.credentials_enc).not.toContain(ssl.creds.store_id);
    const card = overview.gateways.find((g) => g.gateway === 'sslcommerz')!;
    expect(card.fields.find((f) => f.name === 'store_id')!.hint).toBe(
      ssl.creds.store_id,
    );
    expect(card.fields.find((f) => f.name === 'store_passwd')!.hint).toBe(
      '••••7788',
    );
    expect(card.credentials_saved).toEqual({ SANDBOX: true, LIVE: false });
    expect(JSON.stringify(overview)).not.toContain(SECRET_PASSWD);
    expect(JSON.stringify(row.credentials_hint)).not.toContain(SECRET_PASSWD);
    const audit = await db.storeAuditLog.findMany({
      where: { consumer_id: shop.id, action: 'payment.credentials_saved' },
    });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].diff)).not.toContain(SECRET_PASSWD);
    expect(audit[0].diff).toEqual({
      mode: 'SANDBOX',
      fields: ['store_id', 'store_passwd'],
    });
    // A later save of one field keeps the other (a secret is never sent back to be kept)
    await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: { store_id: 'other-store' } },
      shop.actor,
    );
    const ctx = await gateways.contextFor(
      shop.id,
      (await import('../../src/store/payments/adapters')).ADAPTERS.SSLCOMMERZ,
    );
    expect(ctx.ctx.credentials).toEqual({
      store_id: 'other-store',
      store_passwd: SECRET_PASSWD,
    });
  });

  it('[BE-SPAY-102] {PaymentGatewaysService.saveCredentials} (failure) an unknown field, a missing first-time field, an unknown gateway and a missing encryption key are plain refusals', async () => {
    const shop = await payShop();
    await expect(
      gateways.saveCredentials(
        shop.id,
        'sslcommerz',
        { fields: { ...sslFields(), extra: 'x' } },
        shop.actor,
      ),
    ).rejects.toThrow('"extra" is not a field of SSLCommerz.');
    await expect(
      gateways.saveCredentials(
        shop.id,
        'sslcommerz',
        { fields: { store_id: 'only-id' } },
        shop.actor,
      ),
    ).rejects.toThrow('Enter Store password.');
    await expect(
      gateways.saveCredentials(
        shop.id,
        'sslcommerz',
        { fields: { store_id: 'a\u0000b', store_passwd: 'x' } },
        shop.actor,
      ),
    ).rejects.toThrow('Store ID is not valid.');
    await expect(
      gateways.saveCredentials(
        shop.id,
        'nagad',
        { fields: sslFields() },
        shop.actor,
      ),
    ).rejects.toThrow('That payment gateway does not exist.');
    jest.spyOn(config, 'paymentEncryptionKey', 'get').mockReturnValue('');
    await expect(
      gateways.saveCredentials(
        shop.id,
        'sslcommerz',
        { fields: sslFields() },
        shop.actor,
      ),
    ).rejects.toThrow(
      'Payment credentials cannot be saved on this server yet.',
    );
  });

  it('[BE-SPAY-103] {PaymentGatewaysService.update} (failure) a gateway cannot be turned On before a passing test in the mode now selected, and changing the mode or the keys turns it Off', async () => {
    const shop = await payShop();
    await expect(
      gateways.update(shop.id, 'sslcommerz', { enabled: true }, shop.actor),
    ).rejects.toThrow('Save the credentials and test them first.');
    await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: { store_id: 'wrong', store_passwd: 'wrong-password' } },
      shop.actor,
    );
    expect(await gateways.test(shop.id, 'sslcommerz', shop.actor)).toEqual({
      ok: false,
      message: 'Wrong store ID or password.',
    });
    await expect(
      gateways.update(shop.id, 'sslcommerz', { enabled: true }, shop.actor),
    ).rejects.toThrow(
      'Test the connection in Sandbox mode before turning it on.',
    );
    await turnOn(shop, 'sslcommerz');
    expect(
      (
        await db.storePaymentGateway.findFirstOrThrow({
          where: { consumer_id: shop.id },
        })
      ).status,
    ).toBe('ON');
    await gateways.update(shop.id, 'sslcommerz', { mode: 'LIVE' }, shop.actor);
    const live = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(live).toMatchObject({
      mode: 'LIVE',
      enabled: false,
      last_test_ok: null,
      status: 'NOT_SET_UP',
    });
    // Live has no keys yet; saving them turns it Off again and must be tested again
    await expect(
      gateways.test(shop.id, 'sslcommerz', shop.actor),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Save the Live credentials first.',
    });
    await gateways.update(
      shop.id,
      'sslcommerz',
      { mode: 'SANDBOX' },
      shop.actor,
    );
    await gateways.test(shop.id, 'sslcommerz', shop.actor);
    await gateways.update(shop.id, 'sslcommerz', { enabled: true }, shop.actor);
    await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: { store_passwd: SECRET_PASSWD } },
      shop.actor,
    );
    expect(
      (
        await db.storePaymentGateway.findFirstOrThrow({
          where: { consumer_id: shop.id },
        })
      ).enabled,
    ).toBe(false);
  });

  it('[BE-SPAY-104] {PaymentGatewaysService.update} (failure) the plan decides: no gateway feature, or one over the limit, cannot be turned On, and a plan that loses it hides the gateway at checkout', async () => {
    const without = await payShop({ gatewayFeature: false });
    await gateways.saveCredentials(
      without.id,
      'sslcommerz',
      { fields: sslFields() },
      without.actor,
    );
    await gateways.test(without.id, 'sslcommerz', without.actor);
    await expect(
      gateways.update(
        without.id,
        'sslcommerz',
        { enabled: true },
        without.actor,
      ),
    ).rejects.toThrow("Your plan doesn't include online payment gateways.");

    const capped = await payShop({ gatewayFeature: 1 });
    await turnOn(capped, 'sslcommerz');
    await gateways.saveCredentials(
      capped.id,
      'bkash',
      { fields: bkashFields() },
      capped.actor,
    );
    await gateways.test(capped.id, 'bkash', capped.actor);
    await expect(
      gateways.update(capped.id, 'bkash', { enabled: true }, capped.actor),
    ).rejects.toThrow(
      'Your plan allows 1 online payment gateway. Turn another one off first.',
    );
    expect((await gateways.overview(capped.id)).plan).toEqual({
      gateways_allowed: true,
      limit: 1,
      on: 1,
    });

    expect(
      (await pipeline.availableGateways(capped.id)).map((g) => g.adapter.id),
    ).toEqual(['sslcommerz']);
    await db.planFeature.deleteMany({
      where: {
        plan_id: capped.tenant.plan.id,
        feature_key: 'online_store.payment_gateways',
      },
    });
    const plans = await db.consumer.findUniqueOrThrow({
      where: { id: capped.id },
      select: { plan_id: true },
    });
    const own = await db.plan.create({
      data: {
        name: 'No gateways',
        price: 1,
        permissions: await everyPermission(),
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    expect(plans.plan_id).not.toBe(own.id);
    await db.consumer.update({
      where: { id: capped.id },
      data: { plan_id: own.id },
    });
    await clearCache();
    expect(await pipeline.availableGateways(capped.id)).toEqual([]);
  });

  it("[BE-SPAY-105] {PaymentGatewaysService.overview} (cross-tenant) one shop never sees another shop's gateways, hints or webhook URL", async () => {
    const a = await payShop();
    const b = await payShop();
    await gateways.saveCredentials(
      a.id,
      'sslcommerz',
      { fields: sslFields() },
      a.actor,
    );
    const mine = await gateways.overview(b.id);
    expect(
      mine.gateways.every((g) => g.credentials_saved.SANDBOX === false),
    ).toBe(true);
    expect(JSON.stringify(mine)).not.toContain(ssl.creds.store_id);
    const tokensA = await db.storePaymentGateway.findMany({
      where: { consumer_id: a.id },
      select: { webhook_token: true },
    });
    expect(JSON.stringify(mine)).not.toContain(tokensA[0].webhook_token);
    expect(mine.activity).toEqual([]);
  });

  it('[BE-SPAY-106] permissions over HTTP: viewing, switching and keys need their own permission, and a plan without the Online Store is refused', async () => {
    const shop = await payShop();
    const view = await shop.tenant.user(['online_store.view']);
    const payments = await shop.tenant.user([
      'online_store.payments',
      'online_store.payments.view',
    ]);
    const onlySwitch = await shop.tenant.user(['online_store.payments']);
    const keys = await shop.tenant.user([
      'online_store.payments',
      'online_store.payments.view',
      'online_store.secrets',
    ]);
    const as = (user: { id: number; email: string }) =>
      api(app).as({ id: user.id, email: user.email, consumer_id: shop.id });
    expect((await as(view).get('/consumer/store/payments')).status).toBe(403);
    // Managing without viewing is not a way in (D-110): the screen is read first
    expect((await as(onlySwitch).get('/consumer/store/payments')).status).toBe(
      403,
    );
    expect((await as(payments).get('/consumer/store/payments')).status).toBe(
      200,
    );
    const withoutSecrets = await as(payments).put(
      '/consumer/store/payments/gateways/sslcommerz/credentials',
      { fields: sslFields() },
    );
    expect(withoutSecrets.status).toBe(403);
    expect(
      await db.storePaymentGateway.count({
        where: { consumer_id: shop.id, credentials_enc: { not: null } },
      }),
    ).toBe(0);
    const saved = await as(keys).put(
      '/consumer/store/payments/gateways/sslcommerz/credentials',
      { fields: sslFields() },
    );
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(SECRET_PASSWD);
    const test = await as(payments).post(
      '/consumer/store/payments/gateways/sslcommerz/test',
    );
    expect(test.body).toEqual({
      ok: true,
      message: 'Connected to SSLCommerz.',
    });
    const noFeature = await payShop({ storeFeature: false });
    const stranger = noFeature.tenant.adminUser;
    const noPlan = await api(app)
      .as({ id: stranger.id, email: stranger.email, consumer_id: noFeature.id })
      .get('/consumer/store/payments');
    expect(noPlan.status).toBe(403);
    expect(noPlan.body.message).toBe("Your plan doesn't include Online Store.");
    // Not signed in at all
    expect(
      (await api(app).anonymous().get('/consumer/store/payments')).status,
    ).toBe(401);
  });

  // ---------------------------------------------------------------- paying through SSLCommerz

  it('[BE-SPAY-110] {PaymentPipelineService.start} (happy-path) an online order is placed unpaid, an attempt is created with our id as the gateway transaction, and the customer is sent to the hosted page', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { response, sale, attempt } = await placeOnline(shop, 'sslcommerz');
    expect(response.body).toMatchObject({
      payment_method: 'ONLINE',
      cod_amount: '0.00',
      total: '1080.00',
    });
    expect(response.body.payment).toMatchObject({
      status: 'REDIRECT',
      message: null,
    });
    expect(response.body.payment.redirect_url).toMatch(
      new RegExp(`^${ssl.origin}/pay/[A-F0-9]+$`),
    );
    expect(attempt).toMatchObject({
      gateway: 'SSLCOMMERZ',
      mode: 'SANDBOX',
      status: 'REDIRECTED',
      consumer_id: shop.id,
    });
    expect(Number(attempt.amount)).toBe(1080);
    expect(attempt.id).toMatch(/^pa_[0-9a-f]{24}$/);
    expect(ssl.byTran.get(attempt.id)).toBeDefined();
    const session = ssl.byTran.get(attempt.id)!;
    expect(session.success_url).toBe(
      `${ORIGIN(shop)}/pay/return/sslcommerz/${attempt.id}`,
    );
    expect(session.ipn_url).toMatch(
      /\/api\/v1\/public\/pay\/sslcommerz\/[\w-]{20,}\/ipn$/,
    );
    expect(sale).toMatchObject({
      payment_status: 'due',
      online_order_status: 'PENDING',
      stock_state: 'HELD',
    });
    expect(Number(sale.cod_amount)).toBe(0);
    expect(sale.online_order_meta?.payment_method).toBe('ONLINE');
    expect(await db.salePayment.count({ where: { sale_id: sale.id } })).toBe(0);
  });

  it("[BE-SPAY-111] {PaymentPipelineService.start} (failure) a gateway that is off, unknown, down, or an order that is cancelled, paid or someone else's is refused; a down gateway still leaves the order placed", async () => {
    const shop = await payShop();
    // Not turned on
    const refused = await place(
      shop,
      orderBody(shop, {
        payment_method: 'ONLINE',
        payment_gateway: 'sslcommerz',
      }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(
      'That payment method is not available. Please choose another.',
    );
    expect(await db.sale.count({ where: { consumer_id: shop.id } })).toBe(0);
    await turnOn(shop, 'sslcommerz');
    // The gateway refuses the keys later (changed on their side): the order is placed, the payment says why it did not start
    ssl.creds.store_passwd = 'changed-on-their-side';
    const placed = await place(
      shop,
      orderBody(shop, {
        payment_method: 'ONLINE',
        payment_gateway: 'sslcommerz',
      }),
    );
    ssl.creds.store_passwd = SECRET_PASSWD;
    expect(placed.status).toBe(201);
    expect(placed.body.payment).toEqual({
      status: 'FAILED',
      redirect_url: null,
      message: 'Wrong store ID or password.',
    });
    expect(JSON.stringify(placed.body)).not.toContain(SECRET_PASSWD);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(
      (
        await db.paymentAttempt.findFirstOrThrow({
          where: { sale_id: sale.id },
        })
      ).failure_reason,
    ).toBe('START_FAILED');
    // A retry from the order works once the gateway is right again, but not for a wrong phone or a cancelled order
    const phone = sale.customer_phone!;
    const retry = await publicPost(shop, '/payments/start', {
      order: sale.sale_number,
      phone,
      gateway: 'sslcommerz',
    });
    expect(retry.status).toBe(200);
    expect(retry.body.redirect_url).toContain('/pay/');
    const wrongPhone = await publicPost(shop, '/payments/start', {
      order: sale.sale_number,
      phone: nextPhone(),
      gateway: 'sslcommerz',
    });
    expect(wrongPhone.status).toBe(404);
    // It names which phone to type, and is the same answer for an unknown order
    expect(wrongPhone.body.message).toBe(PAY_ORDER_NOT_FOUND);
    await expect(
      pipeline.start({
        consumerId: shop.id,
        saleId: sale.id,
        gatewaySlug: 'nagad',
        origin: ORIGIN(shop),
      }),
    ).rejects.toThrow('That payment method is not available.');
    await sales.updateOnlineOrderStatus(
      sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.actor.userId,
    );
    await expect(
      pipeline.start({
        consumerId: shop.id,
        saleId: sale.id,
        gatewaySlug: 'sslcommerz',
        origin: ORIGIN(shop),
      }),
    ).rejects.toThrow('This order was cancelled.');
  });

  it("[BE-SPAY-112] {PaymentPipelineService.start} (cross-tenant) a shop cannot start a payment for another shop's order", async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    await turnOn(b, 'sslcommerz');
    const { sale } = await placeOnline(a, 'sslcommerz');
    await expect(
      pipeline.start({
        consumerId: b.id,
        saleId: sale.id,
        gatewaySlug: 'sslcommerz',
        origin: ORIGIN(b),
      }),
    ).rejects.toThrow('We could not find that order.');
    expect(
      await db.paymentAttempt.count({ where: { consumer_id: b.id } }),
    ).toBe(0);
  });

  it('[BE-SPAY-113] {PaymentPipelineService.handleReturn} (happy-path) the customer pays on the gateway page and returns: the server verifies, records one gateway payment and marks the order paid; a refresh changes nothing', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { sale, attempt, phone } = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(attempt.id);
    const first = await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      attempt_id: attempt.id,
      order_number: sale.sale_number,
      purchase_event_id: purchaseEventId(shop.id, sale.id),
      total: '1080.00',
      currency: 'BDT',
      status: 'PAID',
      message: null,
      can_retry: false,
      pay_again_blocked: false,
    });
    const again = await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(again.body.status).toBe('PAID');
    const paid = await saleOf(sale.id);
    expect(paid).toMatchObject({
      payment_status: 'paid',
      online_order_status: 'PENDING',
    });
    expect(Number(paid.received_amount)).toBe(1080);
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments[0]).toMatchObject({
      payment_method: 'ONLINE_GATEWAY',
    });
    expect(paid.payments[0].reference).toMatch(/^SSLCommerz BNK/);
    const done = await attemptOf(attempt.id);
    expect(done).toMatchObject({ status: 'PAID', failure_reason: null });
    expect(done.verified_at).not.toBeNull();
    expect(done.gateway_txn_id).toMatch(/^BNK/);
    expect(JSON.stringify(done.raw_last)).not.toContain(SECRET_PASSWD);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.paid' },
      }),
    ).toBe(1);
    // The tracking page reads "Paid"
    const tracked = await request(app.getHttpServer())
      .get('/api/v1/public/store/orders/track')
      .query({ order: sale.sale_number, phone })
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Forwarded-For', address());
    expect(tracked.body.payment_label).toBe('Paid');
    expect(tracked.body.can_pay_online).toBe(false);
  });

  it('[BE-SPAY-114] {PaymentPipelineService.handleReturn} (failure) a forged return, a failed payment and a cancelled one never pay the order; the customer may try again', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const forged = await placeOnline(shop, 'sslcommerz');
    // Nobody paid: the return only claims it
    const claim = await returnTo(shop, 'sslcommerz', forged.attempt.id, {
      status: 'VALID',
      tran_id: forged.attempt.id,
      val_id: 'made-up-val-id',
      amount: '1080.00',
    });
    // A val_id SSLCommerz does not know says nothing: the attempt stays open (asked again by tran_id) and can still be paid
    expect(claim.body).toMatchObject({ status: 'PENDING', can_retry: false });
    expect((await saleOf(forged.sale.id)).payment_status).toBe('due');
    expect((await attemptOf(forged.attempt.id)).status).toBe('REDIRECTED');

    const failed = await placeOnline(shop, 'sslcommerz');
    const failedBack = await returnTo(
      shop,
      'sslcommerz',
      failed.attempt.id,
      await sslCustomer(failed.attempt.id, 'fail'),
    );
    expect(failedBack.body).toMatchObject({
      status: 'FAILED',
      message: 'The payment did not go through.',
      can_retry: true,
    });
    const cancelled = await placeOnline(shop, 'sslcommerz');
    const cancelledBack = await returnTo(
      shop,
      'sslcommerz',
      cancelled.attempt.id,
      await sslCustomer(cancelled.attempt.id, 'cancel'),
    );
    expect(cancelledBack.body).toMatchObject({
      status: 'CANCELLED',
      message: 'You cancelled the payment.',
      can_retry: true,
    });
    for (const o of [failed, cancelled]) {
      expect((await saleOf(o.sale.id)).payment_status).toBe('due');
    }
    // Try again on the failed order: a new attempt, paid this time
    const retry = await publicPost(shop, '/payments/start', {
      order: failed.sale.sale_number,
      phone: failed.phone,
      gateway: 'sslcommerz',
    });
    expect(retry.status).toBe(200);
    const second = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: failed.sale.id, status: 'REDIRECTED' },
    });
    const ok = await returnTo(
      shop,
      'sslcommerz',
      second.id,
      await sslCustomer(second.id),
    );
    expect(ok.body.status).toBe('PAID');
    expect((await saleOf(failed.sale.id)).payment_status).toBe('paid');
  });

  it('[BE-SPAY-115] {PaymentPipelineService.settle} (failure) an amount the gateway reports that is not the amount asked is rejected and flagged, never recorded', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { sale, attempt } = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(attempt.id);
    ssl.byTran.get(attempt.id)!.report_amount = '10.00';
    const result = await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(result.body).toMatchObject({
      status: 'FAILED',
      message: 'The payment could not be confirmed. Please contact the shop.',
    });
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'AMOUNT_MISMATCH',
    });
    expect((await saleOf(sale.id)).payments).toEqual([]);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.mismatch' },
      }),
    ).toBe(1);
  });

  it('[BE-SPAY-116] {PaymentPipelineService.handleIpn} (happy-path) the IPN arriving before the browser pays the order, the return afterwards changes nothing, and both together make one payment', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    ssl.state.ipn = 'before-return';
    const first = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(first.attempt.id);
    // The mock posted the IPN to the real endpoint before sending the browser back
    await waitFor(
      async () => (await attemptOf(first.attempt.id)).status === 'PAID',
    );
    expect(
      (await returnTo(shop, 'sslcommerz', first.attempt.id, params)).body
        .status,
    ).toBe('PAID');
    expect((await saleOf(first.sale.id)).payments).toHaveLength(1);
    const logs = await db.paymentWebhookLog.findMany({
      where: { consumer_id: shop.id },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      gateway: 'SSLCOMMERZ',
      attempt_id: first.attempt.id,
      verified: true,
    });
    expect(JSON.stringify(logs[0].body)).not.toContain('mock-signature');

    // Return and IPN at the same moment: still one payment
    const second = await placeOnline(shop, 'sslcommerz');
    ssl.state.ipn = 'off';
    const params2 = await sslCustomer(second.attempt.id);
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
    });
    const ipn = () =>
      request(app.getHttpServer())
        .post(`/api/v1/public/pay/sslcommerz/${row.webhook_token}/ipn`)
        .type('form')
        .send({
          status: 'VALID',
          tran_id: second.attempt.id,
          val_id: params2.val_id,
          amount: '1080.00',
        });
    const results = await Promise.all([
      returnTo(shop, 'sslcommerz', second.attempt.id, params2),
      ipn(),
      returnTo(shop, 'sslcommerz', second.attempt.id, params2),
      ipn(),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const done = await saleOf(second.sale.id);
    expect(done.payments).toHaveLength(1);
    expect(Number(done.received_amount)).toBe(1080);
    expect(
      await db.storeAuditLog.count({
        where: {
          consumer_id: shop.id,
          action: 'payment.paid',
          entity_id: second.attempt.id,
        },
      }),
    ).toBe(1);
  });

  it('[BE-SPAY-117] {PaymentPipelineService.handleIpn} (failure) an unknown, rotated or other-gateway webhook token is a 404, and a forged IPN for an unpaid attempt pays nothing', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { sale, attempt } = await placeOnline(shop, 'sslcommerz');
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
    });
    const post = (slug: string, token: string, body: object) =>
      request(app.getHttpServer())
        .post(`/api/v1/public/pay/${slug}/${token}/ipn`)
        .type('form')
        .send(body);
    expect((await post('sslcommerz', 'x'.repeat(30), {})).status).toBe(404);
    expect((await post('bkash', row.webhook_token, {})).status).toBe(404);
    expect((await post('nagad', row.webhook_token, {})).status).toBe(404);
    expect((await post('sslcommerz', 'short', {})).status).toBe(404);
    const forged = await post('sslcommerz', row.webhook_token, {
      status: 'VALID',
      tran_id: attempt.id,
      val_id: 'fake',
      amount: '1080.00',
    });
    expect(forged.status).toBe(200);
    expect((await saleOf(sale.id)).payments).toEqual([]);
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    // Rotating the token kills the old URL at once
    await gateways.rotateWebhookToken(shop.id, 'sslcommerz', shop.actor);
    expect((await post('sslcommerz', row.webhook_token, {})).status).toBe(404);
    // An IPN naming another shop's attempt is logged against the token's own shop and settles nothing there
    const other = await payShop();
    await turnOn(other, 'sslcommerz');
    const theirs = await placeOnline(other, 'sslcommerz');
    const fresh = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
    });
    await post('sslcommerz', fresh.webhook_token, {
      status: 'VALID',
      tran_id: theirs.attempt.id,
    });
    expect((await attemptOf(theirs.attempt.id)).status).toBe('REDIRECTED');
  });

  it('[BE-SPAY-118] {PaymentPipelineService.reconcile} (happy-path) a closed browser is recovered at about 2 minutes; an unpaid attempt is asked at 2, 5, 10 and 30 minutes and 1, 3, 6, 12 and 24 hours, then expires and the order stays pending', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const paid = await placeOnline(shop, 'sslcommerz');
    const unpaid = await placeOnline(shop, 'sslcommerz');
    await sslCustomer(paid.attempt.id); // paid on the gateway, browser closed, no IPN
    const start = paid.attempt.created_at.getTime();
    const at = (minutes: number) =>
      pipeline.reconcile(new Date(start + minutes * 60_000));
    // Before 2 minutes nothing is asked
    expect(await at(1.5)).toMatchObject({ checked: 0 });
    expect(await at(2.5)).toMatchObject({
      checked: 2,
      paid: 1,
      expired: 0,
      failed: 0,
    });
    expect((await attemptOf(paid.attempt.id)).status).toBe('PAID');
    expect(Number((await saleOf(paid.sale.id)).received_amount)).toBe(1080);
    expect((await attemptOf(unpaid.attempt.id)).status).toBe('REDIRECTED');
    // Each point of the schedule asks once; nothing in between
    expect((await at(4.5)).checked).toBe(0);
    for (const point of [5, 10, 30, 60, 180, 360, 720]) {
      expect((await at(point + 0.5)).checked).toBe(1);
      expect((await at(point + 1.5)).checked).toBe(0);
    }
    // The last point, 24 hours: asked once more, then it expires; the order is still there, pending and unpaid
    expect(await at(1440.5)).toMatchObject({ checked: 1, expired: 1 });
    expect((await attemptOf(unpaid.attempt.id)).status).toBe('EXPIRED');
    expect(await at(1500)).toMatchObject({ checked: 0 });
    expect(await saleOf(unpaid.sale.id)).toMatchObject({
      online_order_status: 'PENDING',
      payment_status: 'due',
    });
    expect(
      await db.paymentCheck.count({
        where: { attempt_id: unpaid.attempt.id, source: 'RECHECK' },
      }),
    ).toBe(9);
  });

  it('[BE-SPAY-393] {PaymentPipelineService.reconcile} (regression) a payment still pending when the customer came back is asked again at the next point of the schedule, which the return did not delay', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const order = await placeOnline(shop, 'sslcommerz');
    const start = order.attempt.created_at.getTime();
    // The customer is back before the gateway has the money: the answer is pending
    expect(
      (
        await pipeline.settle(order.attempt.id, undefined, {
          source: 'RETURN',
          // Just after the first point of the schedule, before the job has come round to it
          at: new Date(start + 2.1 * 60_000),
        })
      ).paid,
    ).toBe(false);
    await sslCustomer(order.attempt.id); // the gateway records it a little later
    expect(
      await pipeline.reconcile(new Date(start + 1.95 * 60_000)),
    ).toMatchObject({ checked: 0 });
    // The return's own check, made after the 2 minute point, did not stand in for it
    expect(
      await pipeline.reconcile(new Date(start + 2.5 * 60_000)),
    ).toMatchObject({ checked: 1, paid: 1 });
    expect((await attemptOf(order.attempt.id)).status).toBe('PAID');
  });

  it('[BE-SPAY-119] {PaymentPipelineService.settle} (failure) a gateway that is down leaves the attempt open for the next check, and says so without a gateway message or a secret', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(attempt.id);
    ssl.state.failNext = 1; // the validation call answers 503
    const down = await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ status: 'PENDING', can_retry: false });
    expect(JSON.stringify(down.body)).not.toContain(SECRET_PASSWD);
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(sale.id)).payments).toEqual([]);
    // The next ask works
    expect(
      (await returnTo(shop, 'sslcommerz', attempt.id, params)).body.status,
    ).toBe('PAID');
    await expect(pipeline.settle('pa_' + '0'.repeat(24))).rejects.toThrow(
      'We could not find that payment.',
    );
  });

  it("[BE-SPAY-120] {PaymentPipelineService.handleReturn} (cross-tenant) another shop's attempt id, a wrong gateway and a malformed id are all the same 404", async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    await turnOn(b, 'sslcommerz');
    const mine = await placeOnline(a, 'sslcommerz');
    const params = await sslCustomer(mine.attempt.id);
    const stolen = await returnTo(b, 'sslcommerz', mine.attempt.id, params);
    expect(stolen.status).toBe(404);
    expect(stolen.body.message).toBe('We could not find that payment.');
    expect((await returnTo(a, 'bkash', mine.attempt.id, params)).status).toBe(
      404,
    );
    expect((await returnTo(a, 'sslcommerz', 'pa_nothex', params)).status).toBe(
      400,
    );
    expect((await attemptOf(mine.attempt.id)).status).toBe('REDIRECTED');
  });

  it('[BE-SPAY-121] {PaymentPipelineService.settle} (failure) money that arrives for a cancelled order, a second attempt on a paid order, or an order paid another way is kept off the books and flagged for refund', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    // Cancelled while the customer was on the gateway page
    const closed = await placeOnline(shop, 'sslcommerz');
    await sales.updateOnlineOrderStatus(
      closed.sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.actor.userId,
    );
    const closedBack = await returnTo(
      shop,
      'sslcommerz',
      closed.attempt.id,
      await sslCustomer(closed.attempt.id),
    );
    expect(closedBack.body.status).toBe('PENDING');
    expect(await attemptOf(closed.attempt.id)).toMatchObject({
      status: 'PAID',
      failure_reason: 'ORDER_CLOSED',
    });
    expect((await saleOf(closed.sale.id)).payments).toEqual([]);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.paid_unrecorded' },
      }),
    ).toBe(1);
    // Two tabs, two attempts, both paid: the second is flagged, the order is paid once
    const twice = await placeOnline(shop, 'sslcommerz');
    await publicPost(shop, '/payments/start', {
      order: twice.sale.sale_number,
      phone: twice.phone,
      gateway: 'sslcommerz',
    });
    const attempts = await db.paymentAttempt.findMany({
      where: { sale_id: twice.sale.id },
      orderBy: { created_at: 'asc' },
    });
    expect(attempts).toHaveLength(2);
    await returnTo(
      shop,
      'sslcommerz',
      attempts[0].id,
      await sslCustomer(attempts[0].id),
    );
    const second = await returnTo(
      shop,
      'sslcommerz',
      attempts[1].id,
      await sslCustomer(attempts[1].id),
    );
    expect(second.body).toMatchObject({
      status: 'FAILED',
      message:
        'This order was already paid. Please contact the shop for a refund.',
    });
    expect(await attemptOf(attempts[1].id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'DUPLICATE_PAYMENT',
    });
    expect((await saleOf(twice.sale.id)).payments).toHaveLength(1);
    // Paid in cash by staff while the customer was away
    const cashed = await placeOnline(shop, 'sslcommerz');
    await db.salePayment.create({
      data: { sale_id: cashed.sale.id, payment_method: 'CASH', amount: 1080 },
    });
    await db.sale.update({
      where: { id: cashed.sale.id },
      data: { received_amount: 1080, payment_status: 'paid' },
    });
    await returnTo(
      shop,
      'sslcommerz',
      cashed.attempt.id,
      await sslCustomer(cashed.attempt.id),
    );
    expect(await attemptOf(cashed.attempt.id)).toMatchObject({
      status: 'PAID',
      failure_reason: 'ALREADY_PAID',
    });
    // Money not on the books can be refunded without a return, and only that
    const summary = await orders.summary(shop.id, closed.sale.id);
    expect(summary.refund).toMatchObject({
      unrecorded: true,
      can_refund: true,
      amount_left: 1080,
    });
    const user = shop.tenant.adminUser;
    const as = api(app).as({
      id: user.id,
      email: user.email,
      consumer_id: shop.id,
    });
    const refused = await as.post(
      `/consumer/store/payments/orders/${twice.sale.id}/refund`,
      { amount: 100 },
    );
    expect(refused.status).toBe(400);
    const refundedHttp = await as.post(
      `/consumer/store/payments/orders/${closed.sale.id}/refund`,
      { amount: 1080 },
    );
    expect(refundedHttp.status).toBe(200);
    // SSLCommerz only starts the refund: it stays pending until the gateway reports it paid back
    expect(refundedHttp.body).toMatchObject({
      status: 'PENDING',
      gateway: 'sslcommerz',
    });
    expect((await attemptOf(closed.attempt.id)).status).toBe('REFUNDED');
  });

  // ---------------------------------------------------------------- paying through bKash

  it('[BE-SPAY-130] {GatewayTokenService.sourceFor} (happy-path) bKash tokens are cached in the database under a lock: concurrent requests make one grant, an ended token is refreshed, and the third call in an hour is refused without calling bKash', async () => {
    const shop = await payShop();
    await gateways.saveCredentials(
      shop.id,
      'bkash',
      { fields: bkashFields() },
      shop.actor,
    );
    const source = tokens.sourceFor(shop.id, 'BKASH', 'SANDBOX');
    const request1 = jest.fn(
      async (kind: 'grant' | 'refresh', refresh: string | null) => {
        const response = await fetch(
          `${bkash.origin}/tokenized/checkout/token/${kind}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              username: bkash.creds.username,
              password: bkash.creds.password,
            },
            body: JSON.stringify({
              app_key: bkash.creds.app_key,
              app_secret: BKASH_SECRET,
              ...(refresh ? { refresh_token: refresh } : {}),
            }),
          },
        );
        const body = (await response.json()) as {
          id_token: string;
          refresh_token: string;
          expires_in: number;
          statusCode: string;
        };
        if (body.statusCode !== '0000') throw new Error('refused');
        return {
          token: body.id_token,
          refresh: body.refresh_token,
          expiresInSeconds: body.expires_in,
        };
      },
    );
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => source.token(request1)),
    );
    expect(new Set(results).size).toBe(1);
    expect(bkash.state.tokenCalls).toBe(1);
    const stored = await db.gatewayToken.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(stored.token_enc).toMatch(/^v1\./);
    expect(stored.token_enc).not.toContain(results[0]);
    expect(stored).toMatchObject({ calls_in_hour: 1 });
    // The token ends: the stored refresh token is used
    await db.gatewayToken.update({
      where: { id: stored.id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    const refreshed = await source.token(request1);
    expect(refreshed).not.toBe(results[0]);
    expect(request1).toHaveBeenLastCalledWith('refresh', expect.any(String));
    expect(bkash.state.tokenCalls).toBe(2);
    // A third request inside the hour is refused here, before bKash is called
    await db.gatewayToken.update({
      where: { id: stored.id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    await expect(source.token(request1)).rejects.toThrow(
      'bKash allows only two token requests an hour for this account. Please try again later.',
    );
    expect(bkash.state.tokenCalls).toBe(2);
    // An hour later it can ask again (bKash's clock too)
    await fetch(`${bkash.origin}/__mock/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ advance_ms: 3_700_000 }),
    });
    await db.gatewayToken.update({
      where: { id: stored.id },
      data: { window_start: new Date(Date.now() - 3_700_000) },
    });
    await expect(source.token(request1)).resolves.toEqual(expect.any(String));
  });

  it("[BE-SPAY-187] {PaymentGatewaysService.saveCredentials} (failure) saving the keys again does not reset the hour's token count, so bKash is never asked a third time", async () => {
    const shop = await payShop();
    for (let round = 0; round < 2; round++) {
      await gateways.saveCredentials(
        shop.id,
        'bkash',
        { fields: bkashFields() },
        shop.actor,
      );
      expect(await gateways.test(shop.id, 'bkash', shop.actor)).toMatchObject({
        ok: true,
      });
    }
    expect(bkash.state.tokenCalls).toBe(2);
    await gateways.saveCredentials(
      shop.id,
      'bkash',
      { fields: bkashFields() },
      shop.actor,
    );
    expect(await gateways.test(shop.id, 'bkash', shop.actor)).toEqual({
      ok: false,
      message:
        'bKash allows only two token requests an hour for this account. Please try again later.',
    });
    expect(bkash.state.tokenCalls).toBe(2);
  });

  it("[BE-SPAY-131] {GatewayTokenService.invalidate} (cross-tenant) forgetting one shop's token leaves every other shop's token alone", async () => {
    const a = await payShop();
    const b = await payShop();
    for (const shop of [a, b]) {
      await db.gatewayToken.create({
        data: {
          consumer_id: shop.id,
          gateway: 'BKASH',
          mode: 'SANDBOX',
          token_enc: 'v1.x.y.z',
          expires_at: new Date(Date.now() + 3_000_000),
          calls_in_hour: 1,
          window_start: new Date(),
        },
      });
    }
    await tokens.invalidate(a.id, 'BKASH', 'SANDBOX');
    expect(
      (await db.gatewayToken.findFirstOrThrow({ where: { consumer_id: a.id } }))
        .token_enc,
    ).toBeNull();
    expect(
      (await db.gatewayToken.findFirstOrThrow({ where: { consumer_id: b.id } }))
        .token_enc,
    ).toBe('v1.x.y.z');
    expect(
      (await db.gatewayToken.findFirstOrThrow({ where: { consumer_id: a.id } }))
        .calls_in_hour,
    ).toBe(1);
  });

  it('[BE-SPAY-132] {PaymentPipelineService.handleReturn} (happy-path) paying with bKash: create, redirect, return, execute; one token serves the whole payment and the order is paid', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { response, sale, attempt } = await placeOnline(shop, 'bkash');
    expect(response.body.payment.redirect_url).toContain(
      `${bkash.origin}/pay/TR`,
    );
    expect(attempt).toMatchObject({ gateway: 'BKASH', status: 'REDIRECTED' });
    expect(attempt.gateway_ref).toMatch(/^TR/);
    const params = await bkashCustomer(response.body.payment.redirect_url);
    expect(params).toMatchObject({
      status: 'success',
      paymentID: attempt.gateway_ref,
    });
    const back = await returnTo(shop, 'bkash', attempt.id, params);
    expect(back.body).toMatchObject({
      status: 'PAID',
      order_number: sale.sale_number,
    });
    expect(
      (await returnTo(shop, 'bkash', attempt.id, params)).body.status,
    ).toBe('PAID');
    const paid = await saleOf(sale.id);
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments[0].reference).toMatch(/^bKash TRX/);
    expect(paid).toMatchObject({ payment_status: 'paid' });
    // test + create + execute shared one token
    expect(bkash.state.tokenCalls).toBe(1);
    expect(
      JSON.stringify((await attemptOf(attempt.id)).raw_last),
    ).not.toContain(BKASH_SECRET);
  });

  it('[BE-SPAY-133] {PaymentPipelineService.handleReturn} (failure) a bKash failure, a cancel, an invoice that is not ours and a payment id swapped by the browser pay nothing', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const failed = await placeOnline(shop, 'bkash');
    const f = await returnTo(
      shop,
      'bkash',
      failed.attempt.id,
      await bkashCustomer(failed.response.body.payment.redirect_url, 'failure'),
    );
    expect(f.body).toMatchObject({ status: 'FAILED', can_retry: true });
    const cancelled = await placeOnline(shop, 'bkash');
    const c = await returnTo(
      shop,
      'bkash',
      cancelled.attempt.id,
      await bkashCustomer(
        cancelled.response.body.payment.redirect_url,
        'cancel',
      ),
    );
    expect(c.body).toMatchObject({ status: 'CANCELLED' });
    const tampered = await placeOnline(shop, 'bkash');
    const params = await bkashCustomer(
      tampered.response.body.payment.redirect_url,
    );
    await fetch(`${bkash.origin}/__mock/tamper`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentID: tampered.attempt.gateway_ref,
        invoice: 'pa_' + 'f'.repeat(24),
      }),
    });
    const t = await returnTo(shop, 'bkash', tampered.attempt.id, params);
    expect(t.body.status).toBe('FAILED');
    expect(await attemptOf(tampered.attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'ORDER_MISMATCH',
    });
    const swapped = await placeOnline(shop, 'bkash');
    const real = await bkashCustomer(
      swapped.response.body.payment.redirect_url,
    );
    const sw = await returnTo(shop, 'bkash', swapped.attempt.id, {
      ...real,
      paymentID: 'TRSOMEONEELSES',
    });
    expect(sw.body.status).toBe('PENDING');
    for (const o of [failed, cancelled, tampered, swapped]) {
      expect((await saleOf(o.sale.id)).payments).toEqual([]);
    }
  });

  it('[BE-SPAY-134] {PaymentPipelineService.reconcile} (happy-path) a bKash customer who confirmed but never came back is finished by the reconcile job (execute from our side)', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { attempt, sale } = await placeOnline(shop, 'bkash');
    await fetch(`${bkash.origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentID: attempt.gateway_ref }),
    });
    expect(
      await pipeline.reconcile(
        new Date(attempt.created_at.getTime() + 11 * 60_000),
      ),
    ).toMatchObject({ checked: 1, paid: 1 });
    expect(await attemptOf(attempt.id)).toMatchObject({ status: 'PAID' });
    expect((await saleOf(sale.id)).payment_status).toBe('paid');
  });

  it('[BE-BKASH-008] {PaymentPipelineService.reconcile} (happy-path) a bKash payment that was completed but not recorded is found by Query Payment (which names the invoice merchantInvoice) and recorded as paid, not as an order mismatch', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { attempt, sale } = await placeOnline(shop, 'bkash');
    const payment = bkash.payments.get(attempt.gateway_ref!)!;
    payment.verified = true;
    payment.status = 'Completed';
    payment.trxID = 'TRXLATE0001';
    expect(
      await pipeline.reconcile(
        new Date(attempt.created_at.getTime() + 11 * 60_000),
      ),
    ).toMatchObject({ checked: 1, paid: 1 });
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: 'PAID',
      failure_reason: null,
      gateway_txn_id: 'TRXLATE0001',
    });
    expect((await saleOf(sale.id)).payment_status).toBe('paid');
  });

  it('[BE-BKASH-009] {PaymentPipelineService.handleReturn} (failure) a cancelled or failed bKash payment tells the customer clearly, and a refresh of the page gives the same answer and the way to pay again', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const cancelled = await placeOnline(shop, 'bkash');
    const params = await bkashCustomer(
      cancelled.response.body.payment.redirect_url,
      'cancel',
    );
    const first = await returnTo(shop, 'bkash', cancelled.attempt.id, params);
    expect(first.body).toMatchObject({
      status: 'CANCELLED',
      can_retry: true,
      message: expect.stringContaining('cancelled the payment in bKash'),
    });
    const refreshed = await returnTo(
      shop,
      'bkash',
      cancelled.attempt.id,
      params,
    );
    expect(refreshed.body).toMatchObject({
      status: 'CANCELLED',
      can_retry: true,
    });
    const failed = await placeOnline(shop, 'bkash');
    const f = await returnTo(
      shop,
      'bkash',
      failed.attempt.id,
      await bkashCustomer(failed.response.body.payment.redirect_url, 'failure'),
    );
    expect(f.body).toMatchObject({
      status: 'FAILED',
      can_retry: true,
      message: expect.stringContaining('did not take the money'),
    });
  });

  it('[BE-BKASH-014] {StoreOrdersService.track} (happy-path) an unpaid online order says it can still be paid, so a customer whose payment page died can pay again; a cancelled one does not', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { sale, phone } = await placeOnline(shop, 'bkash');
    const track = () =>
      request(app.getHttpServer())
        .get('/api/v1/public/store/orders/track')
        .query({ order: sale.sale_number, phone })
        .set('Host', 'localhost')
        .set(signed(shop.host))
        .set('X-Forwarded-For', address());
    expect((await track()).body.can_pay_online).toBe(true);
    await sales.updateOnlineOrderStatus(
      sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.actor.userId,
    );
    expect((await track()).body.can_pay_online).toBe(false);
  });

  it('[BE-SSL-008] {PaymentPipelineService.handleReturn} (failure) a forged return with a made-up val_id does not close the open attempt: the real payment that follows still pays the order', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    const forged = await returnTo(shop, 'sslcommerz', attempt.id, {
      status: 'VALID',
      tran_id: attempt.id,
      val_id: 'made-up-val-id',
      amount: '1080.00',
    });
    expect(forged.body.status).toBe('PENDING');
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    const real = await returnTo(
      shop,
      'sslcommerz',
      attempt.id,
      await sslCustomer(attempt.id),
    );
    expect(real.body.status).toBe('PAID');
    expect((await saleOf(sale.id)).payment_status).toBe('paid');
  });

  it('[BE-SSL-010] {PaymentPipelineService.settle} (happy-path) a payment SSLCommerz flags "Success with risk" is paid and staff see a risk entry in the history', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(attempt.id);
    ssl.byTran.get(attempt.id)!.risky = true;
    const result = await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(result.body.status).toBe('PAID');
    expect((await saleOf(sale.id)).payment_status).toBe('paid');
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.risk_flagged' },
      }),
    ).toBe(1);
    expect((await orders.summary(shop.id, sale.id)).attempts).toEqual([
      expect.objectContaining({ status: 'PAID', risk_flagged: true }),
    ]);
  });

  it('[BE-SSL-011] {PaymentPipelineService.settle} (failure) a payment SSLCommerz reports in another currency than BDT is never recorded as paid', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(attempt.id);
    ssl.byTran.get(attempt.id)!.report_currency = 'USD';
    await returnTo(shop, 'sslcommerz', attempt.id, params);
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'AMOUNT_MISMATCH',
    });
    expect((await saleOf(sale.id)).payments).toEqual([]);
  });

  // ---------------------------------------------------------------- refunds and Returns

  async function paidAndOut(shop: Shop, slug: 'sslcommerz' | 'bkash') {
    const placed = await placeOnline(shop, slug);
    const params =
      slug === 'sslcommerz'
        ? await sslCustomer(placed.attempt.id)
        : await bkashCustomer(placed.response.body.payment.redirect_url);
    await returnTo(shop, slug, placed.attempt.id, params);
    await sales.updateOnlineOrderStatus(
      placed.sale.id,
      { status: 'CONFIRMED' } as never,
      shop.id,
      shop.actor.userId,
    );
    await sales.updateOnlineOrderStatus(
      placed.sale.id,
      { status: 'OUT_FOR_DELIVERY' } as never,
      shop.id,
      shop.actor.userId,
    );
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: placed.sale.id },
    });
    return { ...placed, item };
  }
  const makeReturn = (
    shop: Shop,
    order: Awaited<ReturnType<typeof paidAndOut>>,
    amount: number,
    method = 'ONLINE_GATEWAY',
    shipping = 0,
  ) =>
    returns.create(shop.id, shop.actor.userId, {
      original_sale_id: order.sale.id,
      branch_id: shop.branchId,
      items: [
        {
          sale_item_id: order.item.id,
          variant_id: shop.variantId,
          batch_id: shop.batchId,
          quantity: 1,
        },
      ],
      ...(shipping ? { shipping_refund_amount: shipping } : {}),
      payments: [{ payment_method: method, amount }],
    } as never);

  it('[BE-SPAY-140] {ReturnService.create} (happy-path) a return of a gateway-paid order can be refunded to the gateway: the return keeps its line, the attempt becomes partly then fully refunded', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const order = await paidAndOut(shop, 'sslcommerz');
    const first = (await makeReturn(shop, order, 500)) as {
      gateway_refunds: Array<{ status: string }>;
      payments: Array<{ id: number }>;
    };
    expect(first.gateway_refunds).toEqual([
      expect.objectContaining({ status: 'PENDING' }),
    ]);
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    const line = await db.returnPayment.findFirstOrThrow({
      where: { id: first.payments[0].id },
    });
    expect(line).toMatchObject({
      payment_method: 'ONLINE_GATEWAY',
      reference: 'Gateway refund pending',
    });
    expect(
      ssl.sessions.get(ssl.byTran.get(order.attempt.id)!.key)!.refunds,
    ).toEqual([expect.objectContaining({ amount: '500.00', settled: false })]);
    const second = (await makeReturn(
      shop,
      order,
      580,
      'ONLINE_GATEWAY',
      80,
    )) as { gateway_refunds: Array<{ status: string }> };
    // SSLCommerz starts no second refund while one is under way: it is refused and can be tried again later
    expect(second.gateway_refunds[0]).toMatchObject({
      status: 'FAILED',
      message: expect.stringContaining('already has a refund under way'),
    });
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    expect((await orders.summary(shop.id, order.sale.id)).refund).toMatchObject(
      { amount_left: 580, can_refund: true },
    );
    // Once the first is paid back, the refused one goes through when tried again
    await fetch(`${ssl.origin}/__mock/settle-refunds`, { method: 'POST' });
    const failedRow = await db.paymentRefund.findFirstOrThrow({
      where: { attempt_id: order.attempt.id, status: 'FAILED' },
    });
    expect(
      await refunds.retry(shop.id, failedRow.id, shop.actor),
    ).toMatchObject({ status: 'PENDING' });
    expect((await attemptOf(order.attempt.id)).status).toBe('REFUNDED');
  });

  it('[BE-SPAY-141] {ReturnService.create} (failure) a gateway refund for an order not paid online, or for more than was paid, is refused before anything is recorded; a gateway that fails leaves a retryable refund and the return stays', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    // Paid in cash on delivery: nothing to send back to a gateway
    const cod = await place(shop, orderBody(shop));
    const codSale = await db.sale.findFirstOrThrow({
      where: { sale_number: cod.body.order_number, consumer_id: shop.id },
    });
    await sales.updateOnlineOrderStatus(
      codSale.id,
      { status: 'CONFIRMED' } as never,
      shop.id,
      shop.actor.userId,
    );
    await sales.updateOnlineOrderStatus(
      codSale.id,
      { status: 'OUT_FOR_DELIVERY' } as never,
      shop.id,
      shop.actor.userId,
    );
    const codItem = await db.saleItem.findFirstOrThrow({
      where: { sale_id: codSale.id },
    });
    await expect(
      makeReturn(shop, { sale: codSale, item: codItem } as never, 100),
    ).rejects.toThrow(
      'This order was not paid through an online gateway that can refund it.',
    );
    expect(await db.return.count({ where: { consumer_id: shop.id } })).toBe(0);

    const order = await paidAndOut(shop, 'sslcommerz');
    await expect(makeReturn(shop, order, 2000)).rejects.toThrow(
      'Only ৳1080.00 of the online payment can still be refunded.',
    );
    expect(await db.return.count({ where: { consumer_id: shop.id } })).toBe(0);
    // The gateway is down when the refund is sent: the return is recorded, the refund failed and can be tried again
    await ssl.close();
    const failed = (await makeReturn(shop, order, 500)) as {
      gateway_refunds: Array<{ status: string; message: string }>;
      payments: Array<{ id: number }>;
    };
    ssl = await startSslcommerzMock({
      store_passwd: SECRET_PASSWD,
      ipn: 'off',
      port: Number(new URL(ssl.origin).port),
    });
    expect(failed.gateway_refunds[0]).toMatchObject({
      status: 'FAILED',
      message:
        'The payment gateway did not answer. Please try again in a moment.',
    });
    expect(await db.return.count({ where: { consumer_id: shop.id } })).toBe(1);
    expect(
      (
        await db.returnPayment.findFirstOrThrow({
          where: { id: failed.payments[0].id },
        })
      ).reference,
    ).toMatch(/^Gateway refund failed/);
    const row = await db.paymentRefund.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(row.status).toBe('FAILED');
    expect((await attemptOf(order.attempt.id)).status).toBe('PAID');
    // The mock was restarted: the session is gone there, so the retry is refused by the gateway, plainly
    const retried = await refunds.retry(shop.id, row.id, shop.actor);
    expect(retried.status).toBe('FAILED');
    expect(retried.message).toBe(
      'SSLCommerz refused the refund. Refund it in the SSLCommerz panel.',
    );
    await expect(refunds.retry(shop.id, 999999, shop.actor)).rejects.toThrow(
      'Refund not found.',
    );
  });

  it("[BE-SPAY-142] {PaymentRefundService.refundOrder} (failure) refunds need an online payment, a positive amount within what is left, and cannot reach another shop's order", async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'bkash');
    await turnOn(b, 'bkash');
    const order = await paidAndOut(a, 'bkash');
    await expect(
      refunds.refundOrder({
        consumerId: a.id,
        saleId: order.sale.id,
        amount: 0,
        actor: a.actor,
      }),
    ).rejects.toThrow('Enter an amount to refund.');
    await expect(
      refunds.refundOrder({
        consumerId: b.id,
        saleId: order.sale.id,
        amount: 100,
        actor: b.actor,
      }),
    ).rejects.toThrow('This order was not paid through an online gateway.');
    await expect(
      refunds.refundOrder({
        consumerId: a.id,
        saleId: order.sale.id,
        amount: 5000,
        actor: a.actor,
      }),
    ).rejects.toThrow('Only ৳1080.00 of this payment can still be refunded.');
    expect(await db.paymentRefund.count()).toBe(0);
    const ok = await refunds.refundOrder({
      consumerId: a.id,
      saleId: order.sale.id,
      amount: 80.5,
      actor: a.actor,
    });
    expect(ok).toMatchObject({ status: 'DONE', gateway: 'bkash' });
    expect(await refunds.refundableFor(b.id, order.sale.id)).toBeNull();
    expect(await refunds.refundableFor(a.id, order.sale.id)).toMatchObject({
      amount_left: 999.5,
      label: 'bKash',
    });
    await expect(refunds.retry(b.id, ok.refund_id, b.actor)).rejects.toThrow(
      'Refund not found.',
    );
    await expect(refunds.retry(a.id, ok.refund_id, a.actor)).rejects.toThrow(
      'Only a refund that failed can be tried again.',
    );
  });

  it('[BE-SPAY-143] {PaymentRefundService.refundOrder} (happy-path) two refunds at once never refund more than was paid', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const order = await paidAndOut(shop, 'sslcommerz');
    // The gateway takes a moment to answer, as a real one does. Without it the answer to the second refund (refused, so FAILED and no
    // longer counted) could land before the third refund is checked, and the third would pass the check too: the money is still safe
    // (the gateway refuses it) but the outcome would depend on how fast this machine is.
    ssl.state.refundDelayMs = 1500;
    let results: PromiseSettledResult<unknown>[];
    try {
      results = await Promise.allSettled(
        [1, 2, 3].map(() =>
          refunds.refundOrder({
            consumerId: shop.id,
            saleId: order.sale.id,
            amount: 500,
            actor: shop.actor,
          }),
        ),
      );
    } finally {
      ssl.state.refundDelayMs = 0;
    }
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    // One refund is under way at the gateway; the other asked at the same moment was refused
    const rows = await db.paymentRefund.findMany();
    const sum = rows
      .filter((r) => r.status === 'PENDING' || r.status === 'DONE')
      .reduce((s, r) => s + Number(r.amount), 0);
    expect(sum).toBe(500);
    expect(rows.filter((r) => r.status === 'FAILED')).toHaveLength(1);
  });

  it('[BE-SSL-009] {PaymentRefundService.reconcilePending} (happy-path) a refund SSLCommerz only started stays PENDING until the gateway reports it paid back; one it never heard of fails and the money counts as not refunded', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const order = await paidAndOut(shop, 'sslcommerz');
    const returned = (await makeReturn(shop, order, 500)) as {
      payments: Array<{ id: number }>;
    };
    const started = await db.paymentRefund.findFirstOrThrow({
      where: { attempt_id: order.attempt.id },
    });
    expect(started.status).toBe('PENDING');
    const line = () =>
      db.returnPayment.findUniqueOrThrow({
        where: { id: returned.payments[0].id },
      });
    expect((await line()).reference).toBe('Gateway refund pending');
    const later = new Date(Date.now() + 10 * 60_000);
    expect(await refunds.reconcilePending(later)).toMatchObject({
      checked: 1,
      done: 0,
      failed: 0,
    });
    const row = () =>
      db.paymentRefund.findUniqueOrThrow({ where: { id: started.id } });
    expect((await row()).status).toBe('PENDING');
    await fetch(`${ssl.origin}/__mock/settle-refunds`, { method: 'POST' });
    expect(await refunds.reconcilePending(later)).toMatchObject({ done: 1 });
    expect((await row()).status).toBe('DONE');
    expect((await line()).reference).toBe('Refunded to the gateway');
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    // A refund reference the gateway does not know is a failed refund: the attempt is whole again
    const ghost = await db.paymentRefund.create({
      data: {
        consumer_id: shop.id,
        attempt_id: order.attempt.id,
        amount: 100,
        status: 'PENDING',
        gateway_ref: 'nosuchref',
      },
    });
    expect(await refunds.reconcilePending(later)).toMatchObject({ failed: 1 });
    expect(
      (await db.paymentRefund.findUniqueOrThrow({ where: { id: ghost.id } }))
        .status,
    ).toBe('FAILED');
  });

  /** A bKash order, refunded through the real path, then its refund row put back as if bKash's answer had been lost */
  async function lostBkashRefund(amount: number) {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const order = await paidAndOut(shop, 'bkash');
    const first = await refunds.refundOrder({
      consumerId: shop.id,
      saleId: order.sale.id,
      amount,
      actor: shop.actor,
    });
    expect(first.status).toBe('DONE');
    const row = await db.paymentRefund.findUniqueOrThrow({
      where: { id: first.refund_id },
    });
    expect(row.gateway_ref).toMatch(/^RF/);
    const asLost = async (id: number) => {
      await db.$executeRaw`UPDATE "payment_refunds" SET "status" = 'PENDING', "gateway_ref" = NULL, "updated_at" = (now() AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "id" = ${id}`;
    };
    await asLost(row.id);
    return { shop, order, row, asLost };
  }
  const refundRow = (id: number) =>
    db.paymentRefund.findUniqueOrThrow({ where: { id } });

  it("[BE-SPAY-602] {PaymentRefundService.reconcilePending} (happy-path) a bKash refund whose answer was lost stays PENDING, then bKash Refund Status shows it done: it becomes DONE with bKash's refund id, counted once", async () => {
    const { row, order, shop } = await lostBkashRefund(100);
    expect((await refundRow(row.id)).status).toBe('PENDING');
    const later = new Date(Date.now() + 10 * 60_000);
    expect(await refunds.reconcilePending(later)).toMatchObject({
      checked: 1,
      done: 1,
      failed: 0,
    });
    const after = await refundRow(row.id);
    expect(after.status).toBe('DONE');
    expect(after.gateway_ref).toMatch(/^RF/);
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    // One audit line when the refund was first sent, one when the job found it done
    expect(
      await db.storeAuditLog.count({
        where: {
          consumer_id: shop.id,
          action: 'payment.refund_done',
          entity_id: order.attempt.id,
        },
      }),
    ).toBe(2);
    // Done is done: not asked again, and the amount left is unchanged
    expect(await refunds.reconcilePending(later)).toMatchObject({ checked: 0 });
    expect(
      (await refunds.refundableFor(shop.id, order.sale.id))!.amount_left,
    ).toBe(Number(order.attempt.amount) - 100);
  });

  it('[BE-SPAY-603] {PaymentRefundService.reconcilePending} (failure) bKash saying nothing, another amount, or a record from before the refund was sent is never read as a failure or taken as our refund', async () => {
    const { row, order, asLost } = await lostBkashRefund(100);
    const later = new Date(Date.now() + 10 * 60_000);
    // bKash lags (or never made it): the refund made is another amount than the pending row says
    await db.paymentRefund.update({
      where: { id: row.id },
      data: { amount: 150 },
    });
    await asLost(row.id);
    expect(await refunds.reconcilePending(later)).toMatchObject({
      checked: 1,
      done: 0,
      failed: 0,
    });
    expect((await refundRow(row.id)).status).toBe('PENDING');
    // The money still counts as refunded, so the order cannot be refunded twice meanwhile
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    // The refund row was sent after bKash's record: that record is not ours
    await db.paymentRefund.update({
      where: { id: row.id },
      data: { amount: 100, created_at: new Date(Date.now() + 9 * 60_000) },
    });
    await asLost(row.id);
    expect(await refunds.reconcilePending(later)).toMatchObject({
      done: 0,
      failed: 0,
    });
    expect((await refundRow(row.id)).status).toBe('PENDING');
    // A row of its own with the right time and amount does take it
    await db.paymentRefund.update({
      where: { id: row.id },
      data: { created_at: new Date(Date.now() - 60_000) },
    });
    await asLost(row.id);
    expect(await refunds.reconcilePending(later)).toMatchObject({ done: 1 });
  });

  it('[BE-SPAY-604] {PaymentRefundService.reconcilePending} (failure) one bKash refund is never counted for two of ours, an id of another refund is not trusted, and a refund older than 30 days is not asked about', async () => {
    const { row, order, shop, asLost } = await lostBkashRefund(100);
    const later = new Date(Date.now() + 10 * 60_000);
    // A second refund row of the same amount: bKash has made only one
    const twin = await db.paymentRefund.create({
      data: {
        consumer_id: shop.id,
        attempt_id: order.attempt.id,
        amount: 100,
        status: 'PENDING',
        created_at: new Date(Date.now() - 30_000),
      },
    });
    await db.$executeRaw`UPDATE "payment_refunds" SET "updated_at" = (now() AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "id" = ${twin.id}`;
    expect(await refunds.reconcilePending(later)).toMatchObject({
      checked: 2,
      done: 1,
    });
    const rows = await db.paymentRefund.findMany({
      where: { id: { in: [row.id, twin.id] } },
      orderBy: { id: 'asc' },
    });
    expect(rows.map((r) => r.status)).toEqual(['DONE', 'PENDING']);
    expect(rows[1].gateway_ref).toBeNull();
    // Our own refund id on the row must be the record's id
    await asLost(row.id);
    await db.$executeRaw`UPDATE "payment_refunds" SET "gateway_ref" = 'RFNOTOURS', "updated_at" = (now() AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "id" = ${row.id}`;
    // (the twin was asked a moment ago, so only this row is due now)
    expect(await refunds.reconcilePending(new Date())).toMatchObject({
      checked: 1,
      done: 0,
    });
    expect((await refundRow(row.id)).status).toBe('PENDING');
    // Older than 30 days: left for staff
    await db.$executeRaw`UPDATE "payment_refunds" SET "created_at" = now() - interval '31 days', "updated_at" = (now() AT TIME ZONE 'UTC') - interval '31 days' WHERE "id" = ${twin.id}`;
    await db.paymentRefund.delete({ where: { id: row.id } });
    expect(await refunds.reconcilePending(later)).toMatchObject({ checked: 0 });
  });

  // ---------------------------------------------------------------- manual bKash / Nagad

  it('[BE-SPAY-150] {PaymentOrdersService.verifyManual} (happy-path) a customer sends money and gives the transaction ID; staff verify it and the order is paid by MFS, once', async () => {
    const shop = await payShop();
    await gateways.updateManual(
      shop.id,
      'MANUAL_BKASH',
      {
        enabled: true,
        account_number: '01712345678',
        instructions: 'Send Money, then enter the ID',
      },
      shop.actor,
    );
    const cfg = await request(app.getHttpServer())
      .get('/api/v1/public/store/config')
      .set('Host', 'localhost')
      .set(signed(shop.host));
    expect(cfg.body.payment_methods).toEqual([
      expect.objectContaining({ method: 'COD' }),
      {
        method: 'MANUAL_BKASH',
        instructions: 'Send Money, then enter the ID',
        account_number: '01712345678',
      },
    ]);
    const missing = await place(
      shop,
      orderBody(shop, { payment_method: 'MANUAL_BKASH' }),
    );
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe(
      'Enter the transaction ID from bKash or Nagad (6 to 20 letters and numbers).',
    );
    const placed = await place(
      shop,
      orderBody(shop, {
        payment_method: 'MANUAL_BKASH',
        payment_ref: '9A8B7C6D5E',
      }),
    );
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({
      payment_method: 'MANUAL_BKASH',
      cod_amount: '0.00',
      payment: null,
    });
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: placed.body.order_number },
      include: { online_order_meta: true },
    });
    expect(sale.online_order_meta).toMatchObject({
      payment_method: 'MANUAL_BKASH',
      payment_ref: '9A8B7C6D5E',
    });
    expect(sale.payment_status).toBe('due');
    const before = await orders.summary(shop.id, sale.id);
    expect(before).toMatchObject({
      method: 'MANUAL_BKASH',
      method_label: 'bKash (send money)',
      customer_reference: '9A8B7C6D5E',
      can_verify_manual: true,
      due: 1080,
    });
    const user = shop.tenant.adminUser;
    const as = api(app).as({
      id: user.id,
      email: user.email,
      consumer_id: shop.id,
    });
    const verified = await as.post(
      `/consumer/store/payments/orders/${sale.id}/verify-manual`,
      {},
    );
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({
      payment_status: 'paid',
      can_verify_manual: false,
      due: 0,
    });
    const paid = await saleOf(sale.id);
    expect(paid.payments).toEqual([
      expect.objectContaining({
        payment_method: 'MFS',
        reference: 'bKash 9A8B7C6D5E',
      }),
    ]);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.manual_verified' },
      }),
    ).toBe(1);
    expect(
      (
        await as.post(
          `/consumer/store/payments/orders/${sale.id}/verify-manual`,
          {},
        )
      ).status,
    ).toBe(409);
  });

  it('[BE-SPAY-151] {PaymentOrdersService.verifyManual} (failure) a transaction ID cannot be used on two orders, a method that is off is refused, and staff cannot verify a cod order, a cancelled order, a foreign order or too much', async () => {
    const shop = await payShop();
    const other = await payShop();
    expect(
      (
        await place(
          shop,
          orderBody(shop, {
            payment_method: 'MANUAL_NAGAD',
            payment_ref: 'NAGAD12345',
          }),
        )
      ).body.message,
    ).toBe('That payment method is not available. Please choose another.');
    await gateways.updateManual(
      shop.id,
      'MANUAL_NAGAD',
      { enabled: true, account_number: '01812345678' },
      shop.actor,
    );
    await gateways.updateManual(
      other.id,
      'MANUAL_NAGAD',
      { enabled: true, account_number: '01812345679' },
      other.actor,
    );
    const first = await place(
      shop,
      orderBody(shop, {
        payment_method: 'MANUAL_NAGAD',
        payment_ref: 'NAGAD12345',
      }),
    );
    expect(first.status).toBe(201);
    const reused = await place(
      shop,
      orderBody(shop, {
        payment_method: 'MANUAL_NAGAD',
        payment_ref: 'nagad12345',
      }),
    );
    expect(reused.status).toBe(409);
    expect(reused.body.message).toBe(
      'This transaction ID was already used for another order. Please check it and try again.',
    );
    // Another shop may have the same ID
    expect(
      (
        await place(
          other,
          orderBody(other, {
            payment_method: 'MANUAL_NAGAD',
            payment_ref: 'NAGAD12345',
          }),
        )
      ).status,
    ).toBe(201);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    await expect(
      orders.verifyManual(other.id, sale.id, undefined, other.actor),
    ).rejects.toThrow('Order not found');
    await expect(
      orders.verifyManual(shop.id, sale.id, 5000, shop.actor),
    ).rejects.toThrow('That is more than the ৳1080.00 still owed.');
    await expect(
      orders.verifyManual(shop.id, sale.id, -1, shop.actor),
    ).rejects.toThrow('Enter the amount you received.');
    await expect(orders.summary(other.id, sale.id)).rejects.toThrow(
      'Order not found',
    );
    const cod = await place(shop, orderBody(shop));
    const codSale = await db.sale.findFirstOrThrow({
      where: { sale_number: cod.body.order_number, consumer_id: shop.id },
    });
    await expect(
      orders.verifyManual(shop.id, codSale.id, undefined, shop.actor),
    ).rejects.toThrow('This order was not paid by bKash or Nagad send money.');
    await sales.updateOnlineOrderStatus(
      sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.actor.userId,
    );
    await expect(
      orders.verifyManual(shop.id, sale.id, undefined, shop.actor),
    ).rejects.toThrow(
      'Cannot record a payment on a cancelled or returned order.',
    );
    // A part payment leaves the rest owed
    const part = await place(
      shop,
      orderBody(shop, {
        payment_method: 'MANUAL_NAGAD',
        payment_ref: 'NAGAD99999',
      }),
    );
    const partSale = await db.sale.findFirstOrThrow({
      where: { sale_number: part.body.order_number, consumer_id: shop.id },
    });
    expect(
      await orders.verifyManual(shop.id, partSale.id, 500, shop.actor),
    ).toMatchObject({ payment_status: 'partial', due: 580 });
  });

  it('[BE-SPAY-152] COD can be turned off, the public config lists exactly the methods that are on, and a sandbox gateway says so', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    await gateways.updateManual(
      shop.id,
      'MANUAL_BKASH',
      { enabled: true, account_number: '01712345678' },
      shop.actor,
    );
    await gateways.update(
      shop.id,
      'sslcommerz',
      { display_name: 'Card, bKash, Nagad, banks' },
      shop.actor,
    );
    const cfg = async () =>
      (
        await request(app.getHttpServer())
          .get('/api/v1/public/store/config')
          .set('Host', 'localhost')
          .set(signed(shop.host))
      ).body.payment_methods as Array<Record<string, unknown>>;
    expect((await cfg()).map((m) => m.method)).toEqual([
      'COD',
      'MANUAL_BKASH',
      'ONLINE',
    ]);
    expect((await cfg()).find((m) => m.method === 'ONLINE')).toEqual({
      method: 'ONLINE',
      gateway: 'sslcommerz',
      label: 'Card, bKash, Nagad, banks',
      instructions: null,
      test_mode: true,
    });
    expect(JSON.stringify(await cfg())).not.toContain(SECRET_PASSWD);
    await db.storePaymentMethod.update({
      where: { consumer_id_method: { consumer_id: shop.id, method: 'COD' } },
      data: { enabled: false },
    });
    const refused = await place(shop, orderBody(shop));
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(
      'Cash on delivery is not available. Please choose another payment method.',
    );
    await gateways.update(
      shop.id,
      'sslcommerz',
      { enabled: false },
      shop.actor,
    );
    expect((await cfg()).map((m) => m.method)).toEqual(['MANUAL_BKASH']);
  });

  // ---------------------------------------------------------------- support session, holds, secrets

  it("[BE-SPAY-160] {PaymentGatewaysService.grantSupportAccess} (happy-path) PosBuzz support can set up a gateway only inside the owner's support session, is audited by name, and never reads a secret back", async () => {
    const shop = await payShop();
    const admin = await createAdmin(db, {}, [AdminPermission.modify_consumers]);
    const asAdmin = api(app).asAdmin({ id: admin.id, email: admin.email });
    const path = `/admin/consumers/${shop.id}/store/payments`;
    expect(
      (
        await asAdmin.put(`${path}/gateways/sslcommerz/credentials`, {
          fields: sslFields(),
        })
      ).status,
    ).toBe(403);
    expect(
      await db.storePaymentGateway.count({
        where: { consumer_id: shop.id, credentials_enc: { not: null } },
      }),
    ).toBe(0);
    await gateways.grantSupportAccess(shop.id, 2, shop.actor);
    const saved = await asAdmin.put(`${path}/gateways/sslcommerz/credentials`, {
      fields: sslFields(),
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(SECRET_PASSWD);
    expect(
      (await asAdmin.post(`${path}/gateways/sslcommerz/test`)).body,
    ).toMatchObject({ ok: true });
    expect(
      (await asAdmin.patch(`${path}/gateways/sslcommerz`, { enabled: true }))
        .status,
    ).toBe(200);
    const overview = await asAdmin.get(path);
    expect(JSON.stringify(overview.body)).not.toContain(SECRET_PASSWD);
    const mine = await gateways.overview(shop.id);
    expect(mine.activity.map((a) => a.by)).toContain(
      `PosBuzz support (${admin.name})`,
    );
    expect(
      mine.activity.find((a) => a.action === 'payment.credentials_saved')!.by,
    ).toBe(`PosBuzz support (${admin.name})`);
    expect(mine.support_session).not.toBeNull();
    // The owner ends it; support is locked out again. A session that ran out is the same.
    await gateways.revokeSupportAccess(shop.id, shop.actor);
    expect(
      (await asAdmin.patch(`${path}/gateways/sslcommerz`, { enabled: false }))
        .status,
    ).toBe(403);
    await gateways.grantSupportAccess(shop.id, 1, shop.actor);
    await db.storeSupportSession.updateMany({
      where: { consumer_id: shop.id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect((await asAdmin.get(path)).status).toBe(403);
    // A session for one shop gives nothing on another
    const other = await payShop();
    await gateways.grantSupportAccess(shop.id, 1, shop.actor);
    expect(
      (await asAdmin.get(`/admin/consumers/${other.id}/store/payments`)).status,
    ).toBe(403);
    // Support without the consumer permission is refused whatever the session
    const reader = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    expect(
      (await api(app).asAdmin({ id: reader.id, email: reader.email }).get(path))
        .status,
    ).toBe(403);
  });

  it('[BE-SPAY-161] {PaymentGatewaysService.grantSupportAccess} (failure) a support session is at most 24 hours and revoking one that does not exist is harmless', async () => {
    const shop = await payShop();
    const user = shop.tenant.adminUser;
    const as = api(app).as({
      id: user.id,
      email: user.email,
      consumer_id: shop.id,
    });
    expect(
      (await as.post('/consumer/store/payments/support-access', { hours: 25 }))
        .status,
    ).toBe(400);
    expect(
      (await as.post('/consumer/store/payments/support-access', { hours: 0 }))
        .status,
    ).toBe(400);
    const granted = await as.post('/consumer/store/payments/support-access', {
      hours: 24,
    });
    expect(granted.status).toBe(200);
    const session = await db.storeSupportSession.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(session.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(
      24 * 3_600_000,
    );
    expect(
      (await as.delete('/consumer/store/payments/support-access')).status,
    ).toBe(200);
    expect(
      (await as.delete('/consumer/store/payments/support-access')).status,
    ).toBe(200);
    await expect(gateways.assertSupportSession(shop.id)).rejects.toThrow(
      'The shop has not allowed PosBuzz support',
    );
  });

  it('[BE-SPAY-162] a web order that has been paid is not released by the hold-expiry job, an unpaid one is', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const paid = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      paid.attempt.id,
      await sslCustomer(paid.attempt.id),
    );
    const unpaid = await placeOnline(shop, 'sslcommerz');
    const stock = context.moduleRef.get(OnlineOrderStockService, {
      strict: false,
    });
    const result = await stock.releaseExpiredHolds(
      new Date(Date.now() + 72 * 3_600_000),
    );
    expect(result).toMatchObject({ released: 1 });
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: paid.sale.id } }))
        .hold_expired_at,
    ).toBeNull();
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: unpaid.sale.id } }))
        .hold_expired_at,
    ).not.toBeNull();
  });

  it('[BE-SPAY-163] secrets never reach a log line, an error, a response, a stored gateway answer or the webhook log, whatever fails', async () => {
    const captured: string[] = [];
    const record = (...args: unknown[]) =>
      void captured.push(
        args
          .map((a) =>
            a instanceof Error
              ? `${a.message}\n${a.stack ?? ''}`
              : typeof a === 'string'
                ? a
                : JSON.stringify(a),
          )
          .join(' '),
      );
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(record);
    }
    jest.spyOn(console, 'error').mockImplementation(record);
    jest.spyOn(console, 'warn').mockImplementation(record);
    jest.spyOn(console, 'log').mockImplementation(record);
    const bodies: string[] = [];
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    await turnOn(shop, 'bkash');
    // wrong keys, gateway down, forged return, mismatch, token limit
    const wrong = await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: { store_passwd: 'wrong-pass-WRONGPW' } },
      shop.actor,
    );
    bodies.push(
      JSON.stringify(wrong),
      JSON.stringify(await gateways.test(shop.id, 'sslcommerz', shop.actor)),
    );
    await gateways.saveCredentials(
      shop.id,
      'sslcommerz',
      { fields: sslFields() },
      shop.actor,
    );
    await gateways.test(shop.id, 'sslcommerz', shop.actor);
    await gateways.update(shop.id, 'sslcommerz', { enabled: true }, shop.actor);
    const a = await placeOnline(shop, 'sslcommerz');
    ssl.state.failNext = 4;
    bodies.push(
      JSON.stringify(
        (
          await returnTo(
            shop,
            'sslcommerz',
            a.attempt.id,
            await sslCustomer(a.attempt.id),
          )
        ).body,
      ),
    );
    ssl.byTran.get(a.attempt.id)!.report_amount = '1.00';
    bodies.push(
      JSON.stringify(
        (await returnTo(shop, 'sslcommerz', a.attempt.id, {})).body,
      ),
    );
    await db.gatewayToken.deleteMany({});
    bkash.state.grants.push(Date.now(), Date.now());
    const b = await place(
      shop,
      orderBody(shop, { payment_method: 'ONLINE', payment_gateway: 'bkash' }),
    );
    bodies.push(JSON.stringify(b.body));
    bodies.push(JSON.stringify(await gateways.overview(shop.id)));
    for (const attempt of await db.paymentAttempt.findMany({})) {
      bodies.push(JSON.stringify(attempt));
    }
    for (const log of await db.paymentWebhookLog.findMany({})) {
      bodies.push(JSON.stringify(log));
    }
    for (const audit of await db.storeAuditLog.findMany({})) {
      bodies.push(JSON.stringify({ ...audit, id: String(audit.id) }));
    }
    bodies.push(JSON.stringify(await db.storePaymentGateway.findMany({})));
    const everything = [...captured, ...bodies].join('\n');
    for (const value of [
      SECRET_PASSWD,
      BKASH_SECRET,
      bkash.creds.password,
      'wrong-pass-WRONGPW',
    ]) {
      expect(everything).not.toContain(value);
    }
  });

  // ---------------------------------------------------------------- the rest of the service surface

  it('[BE-SPAY-170] {PaymentGatewaysService.ensureRow} (happy-path) the first visit makes one Off row per gateway with its own webhook token, and a second visit makes none', async () => {
    const shop = await payShop();
    await gateways.overview(shop.id);
    await gateways.overview(shop.id);
    const rows = await db.storePaymentGateway.findMany({
      where: { consumer_id: shop.id },
      orderBy: { position: 'asc' },
    });
    expect(rows.map((r) => [r.gateway, r.enabled, r.mode, r.status])).toEqual([
      ['SSLCOMMERZ', false, 'SANDBOX', 'NOT_SET_UP'],
      ['BKASH', false, 'SANDBOX', 'NOT_SET_UP'],
      ['AAMARPAY', false, 'SANDBOX', 'NOT_SET_UP'],
      ['SHURJOPAY', false, 'SANDBOX', 'NOT_SET_UP'],
      ['PORTWALLET', false, 'SANDBOX', 'NOT_SET_UP'],
      ['EPS', false, 'SANDBOX', 'NOT_SET_UP'],
      ['PAYSTATION', false, 'SANDBOX', 'NOT_SET_UP'],
    ]);
    expect(new Set(rows.map((r) => r.webhook_token)).size).toBe(7);
    expect(rows.every((r) => r.webhook_token.length >= 30)).toBe(true);
    // Two first visits at the same moment still end with one row each
    const other = await payShop();
    await Promise.all([
      gateways.overview(other.id),
      gateways.overview(other.id),
      gateways.overview(other.id),
    ]);
    expect(
      await db.storePaymentGateway.count({ where: { consumer_id: other.id } }),
    ).toBe(7);
  });

  it("[BE-SPAY-171] {PaymentGatewaysService.ipnUrl} (happy-path) the IPN address is on the API domain with the shop's token, and only the gateways that need it show it", async () => {
    const shop = await payShop();
    const overview = await gateways.overview(shop.id);
    const token = (
      await db.storePaymentGateway.findFirstOrThrow({
        where: { consumer_id: shop.id, gateway: 'BKASH' },
      })
    ).webhook_token;
    expect(
      overview.gateways.find((g) => g.gateway === 'bkash')!.webhook,
    ).toEqual({
      setup: 'ask-support',
      url: `${process.env.PUBLIC_API_URL}/api/v1/public/pay/bkash/${token}/ipn`,
    });
    expect(
      overview.gateways.find((g) => g.gateway === 'sslcommerz')!.webhook,
    ).toEqual({ setup: 'per-request', url: null });
    const adapter = (await import('../../src/store/payments/adapters')).ADAPTERS
      .BKASH;
    expect(gateways.ipnUrl(adapter, 'abc')).toBe(
      `${process.env.PUBLIC_API_URL}/api/v1/public/pay/bkash/abc/ipn`,
    );
  });

  it('[BE-SPAY-172] {PaymentGatewaysService.rotateWebhookToken} (happy-path) rotating gives a new token and leaves the other gateway and other shops alone', async () => {
    const a = await payShop();
    const b = await payShop();
    await gateways.overview(a.id);
    await gateways.overview(b.id);
    const before = await db.storePaymentGateway.findMany({
      orderBy: { id: 'asc' },
    });
    await gateways.rotateWebhookToken(a.id, 'sslcommerz', a.actor);
    const after = await db.storePaymentGateway.findMany({
      orderBy: { id: 'asc' },
    });
    const changed = after.filter(
      (row, i) => row.webhook_token !== before[i].webhook_token,
    );
    expect(changed.map((r) => [r.consumer_id, r.gateway])).toEqual([
      [a.id, 'SSLCOMMERZ'],
    ]);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: a.id, action: 'payment.webhook_rotated' },
      }),
    ).toBe(1);
    await expect(
      gateways.rotateWebhookToken(a.id, 'nagad', a.actor),
    ).rejects.toThrow('That payment gateway does not exist.');
  });

  it('[BE-SPAY-173] {PaymentGatewaysService.test} (failure) a test that cannot run says so in plain words and never turns a gateway On, and a failing test on a live gateway marks it as needing attention', async () => {
    const shop = await payShop();
    expect(await gateways.test(shop.id, 'bkash', shop.actor)).toEqual({
      ok: false,
      message: 'Save the Sandbox credentials first.',
    });
    await turnOn(shop, 'bkash');
    // bKash turns the app down later: the next test fails and the card needs attention, still On until the owner decides
    bkash.state.tokens.clear();
    await db.gatewayToken.deleteMany({ where: { consumer_id: shop.id } });
    bkash.creds.app_secret = 'rotated-at-bkash';
    const failed = await gateways.test(shop.id, 'bkash', shop.actor);
    bkash.creds.app_secret = BKASH_SECRET;
    expect(failed).toEqual({
      ok: false,
      message: 'Wrong username, password, app key or app secret.',
    });
    expect(
      await db.storePaymentGateway.findFirstOrThrow({
        where: { consumer_id: shop.id, gateway: 'BKASH' },
      }),
    ).toMatchObject({
      enabled: true,
      status: 'NEEDS_ATTENTION',
      last_test_ok: false,
    });
    await expect(
      gateways.test(shop.id, 'sslcommerz', shop.actor),
    ).resolves.toMatchObject({ ok: false });
  });

  it("[BE-SPAY-174] {PaymentGatewaysService.updateManual} (happy-path) a manual method needs the shop's number to be turned on, keeps what was not sent, and is audited", async () => {
    const shop = await payShop();
    await expect(
      gateways.updateManual(
        shop.id,
        'MANUAL_BKASH',
        { enabled: true },
        shop.actor,
      ),
    ).rejects.toThrow('Enter the number customers should send the money to.');
    const on = await gateways.updateManual(
      shop.id,
      'MANUAL_BKASH',
      {
        enabled: true,
        account_number: '01712345678',
        instructions: 'Use Send Money',
      },
      shop.actor,
    );
    expect(on.manual).toEqual([
      {
        method: 'MANUAL_BKASH',
        enabled: true,
        account_number: '01712345678',
        instructions: 'Use Send Money',
      },
      {
        method: 'MANUAL_NAGAD',
        enabled: false,
        account_number: null,
        instructions: null,
      },
    ]);
    const off = await gateways.updateManual(
      shop.id,
      'MANUAL_BKASH',
      { enabled: false },
      shop.actor,
    );
    expect(off.manual[0]).toEqual({
      method: 'MANUAL_BKASH',
      enabled: false,
      account_number: '01712345678',
      instructions: 'Use Send Money',
    });
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.manual_updated' },
      }),
    ).toBe(2);
    const other = await payShop();
    expect(
      (await gateways.overview(other.id)).manual.every(
        (m) => !m.enabled && m.account_number === null,
      ),
    ).toBe(true);
  });

  it('[BE-SPAY-175] {PaymentGatewaysService.audit} (happy-path) an owner action is attributed to the user and a support action to support by name, with no user', async () => {
    const shop = await payShop();
    await db.$transaction(async (tx) => {
      await gateways.audit(tx, shop.id, shop.actor, 'payment.example', 'x', {
        a: 1,
      });
      await gateways.audit(
        tx,
        shop.id,
        { support: { adminId: 1, name: 'Sadia' }, ip: '10.0.0.1' },
        'payment.example',
        'y',
        {},
      );
    });
    const rows = await db.storeAuditLog.findMany({
      where: { consumer_id: shop.id, action: 'payment.example' },
      orderBy: { id: 'asc' },
    });
    expect(rows.map((r) => [r.user_id, r.support_name, r.ip])).toEqual([
      [shop.actor.userId, null, null],
      [null, 'Sadia', '10.0.0.1'],
    ]);
  });

  it('[BE-SPAY-176] {PaymentGatewaysService.contextFor} (failure) credentials of another mode, a changed encryption key and a value moved to another shop are refused with a plain message', async () => {
    const a = await payShop();
    const b = await payShop();
    const adapter = (await import('../../src/store/payments/adapters')).ADAPTERS
      .SSLCOMMERZ;
    await gateways.saveCredentials(
      a.id,
      'sslcommerz',
      { fields: sslFields() },
      a.actor,
    );
    await expect(
      gateways.contextFor(a.id, adapter, undefined, 'LIVE'),
    ).rejects.toThrow('Save the Live credentials first.');
    const ok = await gateways.contextFor(a.id, adapter);
    expect(ok.ctx).toMatchObject({
      consumerId: a.id,
      mode: 'SANDBOX',
      baseUrl: ssl.origin,
    });
    // A sealed value copied onto another shop's row does not open there
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: a.id, gateway: 'SSLCOMMERZ' },
    });
    await gateways.overview(b.id);
    await db.storePaymentGateway.updateMany({
      where: { consumer_id: b.id, gateway: 'SSLCOMMERZ' },
      data: { credentials_enc: row.credentials_enc },
    });
    await expect(gateways.contextFor(b.id, adapter)).rejects.toThrow(
      'The saved credentials can no longer be read. Please enter them again.',
    );
    jest
      .spyOn(config, 'paymentEncryptionKey', 'get')
      .mockReturnValue(Buffer.alloc(32, 5).toString('base64'));
    await expect(gateways.contextFor(a.id, adapter)).rejects.toThrow(
      'The saved credentials can no longer be read. Please enter them again.',
    );
  });

  it('[BE-SPAY-177] {PaymentGatewaysService.activeSupportSession} (cross-tenant) {PaymentGatewaysService.assertSupportSession} (failure) a session belongs to one shop and ends when revoked or expired', async () => {
    const a = await payShop();
    const b = await payShop();
    await gateways.grantSupportAccess(a.id, 1, a.actor);
    expect(await gateways.activeSupportSession(a.id)).not.toBeNull();
    expect(await gateways.activeSupportSession(b.id)).toBeNull();
    await expect(gateways.assertSupportSession(b.id)).rejects.toThrow(
      'The shop has not allowed PosBuzz support',
    );
    await gateways.revokeSupportAccess(a.id, a.actor);
    expect(await gateways.activeSupportSession(a.id)).toBeNull();
    await expect(gateways.assertSupportSession(a.id)).rejects.toThrow(
      'The shop has not allowed PosBuzz support',
    );
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: a.id, action: 'payment.support_revoked' },
      }),
    ).toBe(1);
  });

  it("[BE-SPAY-178] {PaymentGatewaysService.revokeSupportAccess} (happy-path) revoking closes only this shop's open sessions", async () => {
    const a = await payShop();
    const b = await payShop();
    await gateways.grantSupportAccess(a.id, 3, a.actor);
    await gateways.grantSupportAccess(b.id, 3, b.actor);
    await gateways.revokeSupportAccess(a.id, a.actor);
    expect(
      (
        await db.storeSupportSession.findFirstOrThrow({
          where: { consumer_id: a.id },
        })
      ).revoked_at,
    ).not.toBeNull();
    expect(
      (
        await db.storeSupportSession.findFirstOrThrow({
          where: { consumer_id: b.id },
        })
      ).revoked_at,
    ).toBeNull();
  });

  it('[BE-SPAY-179] {PaymentPipelineService.attemptOf} (failure) {PaymentPipelineService.adapterFor} (happy-path) an attempt is found only for its own shop and gateway, and the adapter is found by its URL word', async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    const { attempt } = await placeOnline(a, 'sslcommerz');
    expect(
      (await pipeline.attemptOf(a.id, 'sslcommerz', attempt.id)).attempt.id,
    ).toBe(attempt.id);
    await expect(
      pipeline.attemptOf(b.id, 'sslcommerz', attempt.id),
    ).rejects.toThrow('We could not find that payment.');
    await expect(pipeline.attemptOf(a.id, 'bkash', attempt.id)).rejects.toThrow(
      'We could not find that payment.',
    );
    await expect(
      pipeline.attemptOf(a.id, 'sslcommerz', 'pa_short'),
    ).rejects.toThrow('We could not find that payment.');
    expect(pipeline.adapterFor('bkash')?.label).toBe('bKash');
    expect(pipeline.adapterFor('nagad')).toBeNull();
  });

  it("[BE-SPAY-180] {PaymentPipelineService.availableGateways} (cross-tenant) {PaymentPipelineService.publicView} (happy-path) only this shop's gateways that are On are offered, and the public view hides everything but the order number, amount and state", async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    expect(
      (await pipeline.availableGateways(a.id)).map((g) => g.adapter.id),
    ).toEqual(['sslcommerz']);
    expect(await pipeline.availableGateways(b.id)).toEqual([]);
    const { attempt, sale } = await placeOnline(a, 'sslcommerz');
    const view = await pipeline.publicView(
      a.id,
      { status: 'REDIRECTED', saleId: sale.id, paid: false, message: null },
      attempt.id,
    );
    expect(view).toEqual({
      attempt_id: attempt.id,
      order_number: sale.sale_number,
      purchase_event_id: purchaseEventId(a.id, sale.id),
      total: '1080.00',
      currency: 'BDT',
      status: 'PENDING',
      message: expect.stringContaining('have not received the payment yet'),
      can_retry: false,
      pay_again_blocked: false,
    });
    await expect(
      pipeline.publicView(
        b.id,
        { status: 'PAID', saleId: sale.id, paid: true, message: null },
        attempt.id,
      ),
    ).rejects.toThrow();
  });

  it("[BE-SPAY-181] {PaymentPipelineService.purgeOldWebhookLogs} (happy-path) webhook logs older than 30 days are deleted, newer ones and other shops' stay", async () => {
    const a = await payShop();
    const b = await payShop();
    const old = new Date(Date.now() - 31 * 86_400_000);
    for (const shop of [a, b]) {
      await db.paymentWebhookLog.create({
        data: { consumer_id: shop.id, gateway: 'SSLCOMMERZ', received_at: old },
      });
      await db.paymentWebhookLog.create({
        data: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
      });
    }
    expect(await pipeline.purgeOldWebhookLogs()).toEqual({ deleted: 2 });
    expect(await db.paymentWebhookLog.count()).toBe(2);
  });

  it('[BE-SPAY-182] {PaymentRefundService.refundableFor} (cross-tenant) {PaymentRefundService.retry} (happy-path) what can be refunded is per shop, and a failed refund goes through when tried again', async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    const order = await paidAndOut(a, 'sslcommerz');
    expect(await refunds.refundableFor(b.id, order.sale.id)).toBeNull();
    expect(await refunds.refundableFor(a.id, order.sale.id)).toMatchObject({
      gateway: 'sslcommerz',
      amount_left: 1080,
      can_refund: true,
      unrecorded: false,
    });
    const refund = await db.paymentRefund.create({
      data: {
        consumer_id: a.id,
        attempt_id: order.attempt.id,
        amount: 300,
        status: 'FAILED',
        message:
          'The payment gateway did not answer. Please try again in a moment.',
      },
    });
    const done = await refunds.retry(a.id, refund.id, a.actor);
    expect(done).toMatchObject({
      status: 'PENDING',
      gateway: 'sslcommerz',
      message: null,
    });
    expect((await attemptOf(order.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    await expect(refunds.retry(b.id, refund.id, b.actor)).rejects.toThrow(
      'Refund not found.',
    );
  });

  it('[BE-SPAY-183] {PaymentOrdersService.summary} (happy-path) the payment side of an order lists its attempts and refunds without any gateway detail that is not for staff', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const order = await paidAndOut(shop, 'sslcommerz');
    await refunds.refundOrder({
      consumerId: shop.id,
      saleId: order.sale.id,
      amount: 100,
      actor: shop.actor,
    });
    const summary = await orders.summary(shop.id, order.sale.id);
    expect(summary).toMatchObject({
      sale_id: order.sale.id,
      order_number: order.sale.sale_number,
      method: 'ONLINE',
      method_label: 'Online payment',
      payment_status: 'paid',
      due: 0,
      can_verify_manual: false,
    });
    expect(summary.attempts).toEqual([
      expect.objectContaining({
        gateway: 'SSLCommerz',
        mode: 'SANDBOX',
        amount: 1080,
        status: 'PARTIAL_REFUNDED',
        refunds: [expect.objectContaining({ amount: 100, status: 'PENDING' })],
      }),
    ]);
    expect(JSON.stringify(summary)).not.toContain('raw_last');
    expect(JSON.stringify(summary)).not.toContain(SECRET_PASSWD);
    const cod = await place(shop, orderBody(shop));
    const codSale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: cod.body.order_number },
    });
    expect(await orders.summary(shop.id, codSale.id)).toMatchObject({
      method: 'COD',
      method_label: 'Cash on delivery',
      attempts: [],
      refund: null,
    });
  });

  it('[BE-SPAY-184] {StoreOrdersService.startPaymentFor} (failure) paying later needs the order number and the same phone, an order of this shop, and a gateway that is on', async () => {
    const a = await payShop();
    const b = await payShop();
    await turnOn(a, 'sslcommerz');
    const { sale, phone } = await placeOnline(a, 'sslcommerz');
    const ok = await publicPost(a, '/payments/start', {
      order: sale.sale_number.toLowerCase(),
      phone,
      gateway: 'sslcommerz',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      status: 'REDIRECT',
      redirect_url: expect.stringContaining('/pay/'),
    });
    expect(
      (
        await publicPost(a, '/payments/start', {
          order: sale.sale_number,
          phone: '01700000000',
          gateway: 'sslcommerz',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await publicPost(b, '/payments/start', {
          order: sale.sale_number,
          phone,
          gateway: 'sslcommerz',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await publicPost(a, '/payments/start', {
          order: 'not-an-order',
          phone,
          gateway: 'sslcommerz',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await publicPost(a, '/payments/start', {
          order: sale.sale_number,
          phone,
          gateway: 'nagad',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await publicPost(a, '/payments/start', {
          order: sale.sale_number,
          phone,
          gateway: 'bkash',
        })
      ).body.message,
    ).toBe('That payment method is not available. Please choose another.');
    // A price or an unknown field is refused like everywhere else on the public API
    expect(
      (
        await publicPost(a, '/payments/start', {
          order: sale.sale_number,
          phone,
          gateway: 'sslcommerz',
          amount: 1,
        })
      ).status,
    ).toBe(400);
  });

  it('[BE-SPAY-185] {ConfigService.gatewayBaseUrl} (happy-path) each gateway has its sandbox and live address, which an environment value can point at a mock', () => {
    jest
      .spyOn(config['configService'], 'get')
      .mockImplementation((key: string) =>
        key === 'BKASH_LIVE_URL' ? 'https://pay.example/v9/' : undefined,
      );
    expect(config.gatewayBaseUrl('bkash', 'LIVE')).toBe(
      'https://pay.example/v9',
    );
    expect(config.gatewayBaseUrl('bkash', 'SANDBOX')).toBe(
      'https://tokenized.sandbox.bka.sh/v2',
    );
    expect(config.gatewayBaseUrl('sslcommerz', 'SANDBOX')).toBe(
      'https://sandbox.sslcommerz.com',
    );
    expect(config.gatewayBaseUrl('sslcommerz', 'LIVE')).toBe(
      'https://securepay.sslcommerz.com',
    );
  });

  it('[BE-SPAY-186] {GatewayTokenService.sourceFor} (failure) a token that the gateway refuses is not cached, the refusal is counted against the hour, and no token request is left half done', async () => {
    const shop = await payShop();
    const source = tokens.sourceFor(shop.id, 'BKASH', 'SANDBOX');
    const { GatewayError } = await import(
      '../../src/store/payments/gateway-adapter'
    );
    await expect(
      source.token(async () => {
        throw new GatewayError(
          'Wrong username, password, app key or app secret.',
        );
      }),
    ).rejects.toThrow('Wrong username, password, app key or app secret.');
    const row = await db.gatewayToken.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(row).toMatchObject({ token_enc: null, calls_in_hour: 1 });
    await expect(
      source.token(async () => {
        throw new Error('socket hang up');
      }),
    ).rejects.toThrow(
      'The payment gateway did not answer. Please try again in a moment.',
    );
    await expect(
      source.token(async () => ({
        token: 'x',
        refresh: null,
        expiresInSeconds: 3600,
      })),
    ).rejects.toThrow('bKash allows only two token requests an hour');
  });

  // ---------------------------------------------------------------- claimed returns, the schedule, staff checks (D-102)

  const hourAfter = (date: Date, minutes: number) =>
    new Date(date.getTime() + minutes * 60_000);
  const ssl_fail = async (attemptId: string) => {
    const params = await sslCustomer(attemptId, 'fail');
    // The browser says it was paid; SSLCommerz says it failed
    return { ...params, status: 'VALID' };
  };
  const sslPaysLater = (attemptId: string) =>
    fetch(`${ssl.origin}/__mock/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        tran_id: attemptId,
        outcome: 'success',
      }).toString(),
    });
  const trackOf = async (shop: Shop, order: string, phone: string) =>
    (
      await request(app.getHttpServer())
        .get('/api/v1/public/store/orders/track')
        .query({ order, phone })
        .set('Host', 'localhost')
        .set(signed(shop.host))
        .set('X-Forwarded-For', address())
    ).body;
  const checksOf = (attemptId: string) =>
    db.paymentCheck.findMany({
      where: { attempt_id: attemptId },
      orderBy: { id: 'asc' },
    });
  /** As if the claim had been made `minutes` ago */
  const ageClaim = (attemptId: string, minutes: number) =>
    db.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        return_claimed_paid_at: new Date(Date.now() - minutes * 60_000),
      },
    });
  const sslIpn = async (shop: Shop, body: Record<string, string>) => {
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SSLCOMMERZ' },
    });
    return request(app.getHttpServer())
      .post(`/api/v1/public/pay/sslcommerz/${row.webhook_token}/ipn`)
      .type('form')
      .send(body);
  };
  const listed = async (shop: Shop, saleId: number) =>
    (await sales.findAllOnlineOrders({}, shop.id)).data.find(
      (o) => o.id === saleId,
    )!;

  it('[BE-SPAY-394] {PaymentPipelineService.handleReturn} (failure) {PaymentPipelineService.payHeld} (happy-path) a return that claims success while the gateway says failed does not close the payment: the customer reads "checking", paying again is refused for 10 minutes everywhere, and a later payment is recorded', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { sale, attempt, phone } = await placeOnline(shop, 'sslcommerz');
    const claim = await ssl_fail(attempt.id);
    const back = await returnTo(shop, 'sslcommerz', attempt.id, claim);
    expect(back.body).toMatchObject({
      status: 'PENDING',
      message: PAYMENT_CHECKING_TEXT,
      can_retry: false,
      pay_again_blocked: true,
    });
    const claimed = await attemptOf(attempt.id);
    expect(claimed.status).toBe('REDIRECTED');
    expect(claimed.return_claimed_paid_at).not.toBeNull();
    expect(await pipeline.payHeld(shop.id, sale.id)).toBe(true);

    const start = () =>
      publicPost(shop, '/payments/start', {
        order: sale.sale_number,
        phone,
        gateway: 'sslcommerz',
      });
    const refused = await start();
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      statusCode: 409,
      message: PAY_AGAIN_HELD_TEXT,
      error: 'Conflict',
    });
    expect(await db.paymentAttempt.count({ where: { sale_id: sale.id } })).toBe(
      1,
    );
    expect(await trackOf(shop, sale.sale_number, phone)).toMatchObject({
      can_pay_online: false,
      payment_checking: true,
      payment_label: 'We are checking your payment',
    });
    // A refresh of the same return keeps the first claim time, and the recheck job keeps it open too
    await returnTo(shop, 'sslcommerz', attempt.id, claim);
    await pipeline.reconcile(hourAfter(attempt.created_at, 2.5));
    const kept = await attemptOf(attempt.id);
    expect(kept.status).toBe('REDIRECTED');
    expect(kept.return_claimed_paid_at).toEqual(claimed.return_claimed_paid_at);
    // "Check again" on the result page (no gateway fields) still says checking
    expect(
      (await returnTo(shop, 'sslcommerz', attempt.id, {})).body,
    ).toMatchObject({ status: 'PENDING', pay_again_blocked: true });

    // 10 minutes after the claim paying again is offered; the order still says it is being checked
    await ageClaim(attempt.id, 11);
    expect(await pipeline.payHeld(shop.id, sale.id)).toBe(false);
    expect(await trackOf(shop, sale.sale_number, phone)).toMatchObject({
      can_pay_online: true,
      payment_checking: false,
      payment_label: 'We are checking your payment',
    });
    // The gateway saying PAID wins in the end
    await sslPaysLater(attempt.id);
    expect(
      await pipeline.reconcile(hourAfter(attempt.created_at, 5.5)),
    ).toMatchObject({ checked: 1, paid: 1 });
    expect((await saleOf(sale.id)).payment_status).toBe('paid');
    expect((await listed(shop, sale.id)).payment_unconfirmed).toBe(false);
  });

  it('[BE-SPAY-396] {PaymentPipelineService.settle} (failure) bKash: a "success" return that Execute refuses stays open and checking, and pay again waits', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { sale, attempt, phone, response } = await placeOnline(shop, 'bkash');
    const params = await bkashCustomer(
      response.body.payment.redirect_url,
      'failure',
    );
    const back = await returnTo(shop, 'bkash', attempt.id, {
      ...params,
      status: 'success',
    });
    expect(back.body).toMatchObject({
      status: 'PENDING',
      message: PAYMENT_CHECKING_TEXT,
      can_retry: false,
      pay_again_blocked: true,
    });
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    expect(
      (
        await publicPost(shop, '/payments/start', {
          order: sale.sale_number,
          phone,
          gateway: 'bkash',
        })
      ).status,
    ).toBe(409);
  });

  it('[BE-SPAY-397] {PaymentPipelineService.settle} (failure) a failed return the gateway confirms closes at once, only a return can claim success, a start that failed is never asked, and a wrong amount is refused even with a claim', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    // A failed return: closed at once, nothing held (BE-SPAY-114 covers cancel)
    const failed = await placeOnline(shop, 'sslcommerz');
    const back = await returnTo(
      shop,
      'sslcommerz',
      failed.attempt.id,
      await sslCustomer(failed.attempt.id, 'fail'),
    );
    expect(back.body).toMatchObject({
      status: 'FAILED',
      can_retry: true,
      pay_again_blocked: false,
    });
    // An IPN saying "paid" is not a claim by the customer's return: the gateway's "failed" closes the attempt
    const noticed = await placeOnline(shop, 'sslcommerz');
    const claim = await ssl_fail(noticed.attempt.id);
    expect((await sslIpn(shop, claim)).status).toBe(200);
    expect(await attemptOf(noticed.attempt.id)).toMatchObject({
      status: 'FAILED',
      return_claimed_paid_at: null,
    });
    // A claim does not soften a wrong amount
    const wrong = await placeOnline(shop, 'sslcommerz');
    const params = await sslCustomer(wrong.attempt.id);
    await fetch(`${ssl.origin}/__mock/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        tran_id: wrong.attempt.id,
        report_amount: '10.00',
      }).toString(),
    });
    const seen = await attemptOf(wrong.attempt.id);
    const answer = await returnTo(shop, 'sslcommerz', seen.id, {
      status: 'VALID',
      tran_id: seen.id,
    });
    expect(params.status).toBe('VALID');
    expect(answer.body.status).toBe('FAILED');
    expect(await attemptOf(wrong.attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'AMOUNT_MISMATCH',
    });
    // A payment that never started: no check by a notice, staff or the job
    ssl.creds.store_passwd = 'changed-on-their-side';
    const down = await placeOnline(shop, 'sslcommerz');
    ssl.creds.store_passwd = SECRET_PASSWD;
    expect(down.attempt).toMatchObject({
      status: 'FAILED',
      failure_reason: 'START_FAILED',
    });
    await sslIpn(shop, { status: 'VALID', tran_id: down.attempt.id });
    await orders.checkAgain(shop.id, down.sale.id, down.attempt.id, shop.actor);
    await pipeline.reconcile(hourAfter(down.attempt.created_at, 2.5));
    expect(await checksOf(down.attempt.id)).toEqual([]);
  });

  it('[BE-SPAY-398] {PaymentPipelineService.reconcile} (happy-path) return, notice and staff checks never delay a scheduled one, and after a job outage the missed points make one check', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    const at = (minutes: number) => hourAfter(attempt.created_at, minutes);
    // The job was down for 4 hours: the 2, 5, 10, 30 minute, 1 and 3 hour points are one check now, not six
    expect((await pipeline.reconcile(at(4 * 60))).checked).toBe(1);
    expect((await pipeline.reconcile(at(4 * 60 + 1))).checked).toBe(0);
    expect((await pipeline.reconcile(at(4 * 60 + 2))).checked).toBe(0);
    // Checks from elsewhere just after the 6 hour point, before the job comes round, do not count as it
    await orders.checkAgain(shop.id, sale.id, attempt.id, shop.actor);
    for (const source of ['RETURN', 'IPN', 'STAFF'] as const) {
      await pipeline.settle(attempt.id, undefined, {
        source,
        at: at(6 * 60 + 0.1),
      });
    }
    expect((await pipeline.reconcile(at(6 * 60 + 0.5))).checked).toBe(1);
    expect(
      (await checksOf(attempt.id)).filter((c) => c.source === 'RECHECK'),
    ).toHaveLength(2);
  });

  it('[BE-SPAY-399] {PaymentOrdersService.checkAgain} (happy-path) {PaymentOrdersService.summary} (happy-path) a claimed payment still unpaid after 24 hours flags the order for staff and in the list; "Check again" records it once the gateway has the money', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt, sale } = await placeOnline(shop, 'sslcommerz');
    await returnTo(shop, 'sslcommerz', attempt.id, await ssl_fail(attempt.id));
    expect((await listed(shop, sale.id)).payment_unconfirmed).toBe(false);
    expect(
      await pipeline.reconcile(hourAfter(attempt.created_at, 24 * 60 + 1)),
    ).toMatchObject({ checked: 1, expired: 1 });
    const flag = 'Payment unconfirmed, check the gateway panel';
    const summary = await orders.summary(shop.id, sale.id);
    expect(summary.unconfirmed_message).toBe(flag);
    expect(summary.attempts[0]).toMatchObject({
      status: 'EXPIRED',
      unconfirmed: true,
    });
    expect((await listed(shop, sale.id)).payment_unconfirmed).toBe(true);
    // The customer's result page does not call it failed
    expect(
      (await returnTo(shop, 'sslcommerz', attempt.id, {})).body,
    ).toMatchObject({ status: 'PENDING', message: PAYMENT_UNCONFIRMED_TEXT });
    // Never asked again by the job
    expect(
      (await pipeline.reconcile(hourAfter(attempt.created_at, 48 * 60)))
        .checked,
    ).toBe(0);

    const still = await orders.checkAgain(
      shop.id,
      sale.id,
      attempt.id,
      shop.actor,
    );
    expect(still.check).toEqual({
      paid: false,
      message: 'The gateway still does not show a payment.',
    });
    expect(still.unconfirmed_message).toBe(flag);
    await sslPaysLater(attempt.id);
    const paid = await orders.checkAgain(
      shop.id,
      sale.id,
      attempt.id,
      shop.actor,
    );
    expect(paid.check).toEqual({
      paid: true,
      message:
        'The gateway says this payment is paid. It is recorded on the order.',
    });
    expect(paid.unconfirmed_message).toBeNull();
    expect(paid.payment_status).toBe('paid');
    expect(
      paid.attempts[0].checks.filter((c) => c.source === 'STAFF'),
    ).toMatchObject([
      { gateway_status: 'PAID', result_status: 'PAID' },
      { gateway_status: 'FAILED', result_status: 'EXPIRED' },
    ]);
    expect((await saleOf(sale.id)).payments).toHaveLength(1);
    expect((await listed(shop, sale.id)).payment_unconfirmed).toBe(false);
    const again = await orders.checkAgain(
      shop.id,
      sale.id,
      attempt.id,
      shop.actor,
    );
    expect(again.check.message).toBe(
      'This payment is already decided, so the gateway was not asked.',
    );
    expect((await saleOf(sale.id)).payments).toHaveLength(1);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.staff_check' },
      }),
    ).toBe(3);
  });

  it('[BE-SPAY-400] {PaymentOrdersService.checkAgain} (failure) {PaymentOrdersService.checkAgain} (cross-tenant) "Check again" needs the orders permission, reaches only this shop\'s order and its own attempt, says why a gateway cannot be asked, and is rate limited', async () => {
    const shop = await payShop();
    const other = await payShop();
    await turnOn(shop, 'sslcommerz');
    await turnOn(other, 'sslcommerz');
    const mine = await placeOnline(shop, 'sslcommerz');
    const mineToo = await placeOnline(shop, 'sslcommerz');
    const theirs = await placeOnline(other, 'sslcommerz');
    await expect(
      orders.checkAgain(shop.id, theirs.sale.id, theirs.attempt.id, shop.actor),
    ).rejects.toThrow('Order not found');
    await expect(
      orders.checkAgain(shop.id, mine.sale.id, theirs.attempt.id, shop.actor),
    ).rejects.toThrow('We could not find that payment.');
    await expect(
      orders.checkAgain(shop.id, mine.sale.id, mineToo.attempt.id, shop.actor),
    ).rejects.toThrow('We could not find that payment.');
    expect(await checksOf(theirs.attempt.id)).toEqual([]);

    const as = async (permissions: Parameters<typeof shop.tenant.user>[0]) => {
      const user = await shop.tenant.user(permissions);
      return api(app).as({
        id: user.id,
        email: user.email,
        consumer_id: shop.id,
      });
    };
    const path = `/consumer/store/payments/orders/${mine.sale.id}/attempts/${mine.attempt.id}/check`;
    expect((await (await as(['online_store.view'])).post(path)).status).toBe(
      403,
    );
    const staff = await as(['online_store.orders']);
    ssl.state.failNext = 1;
    // No val_id: the lookup by our id answers 503 once
    const down = await staff.post(path);
    expect(down.status).toBe(200);
    expect(down.body.check.message).toMatch(
      /^The gateway could not be asked: /,
    );
    expect(JSON.stringify(down.body)).not.toContain(SECRET_PASSWD);
    for (let i = 0; i < 4; i++) {
      expect((await staff.post(path)).status).toBe(200);
    }
    const limited = await staff.post(path);
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({
      statusCode: 429,
      error: 'Too Many Requests',
    });
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('[BE-SPAY-401] {PaymentPipelineService.handleIpn} (happy-path) a later notice for a failed, cancelled or expired attempt asks the gateway again and records the money, with the same safeguards', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const pay = async (attemptId: string) => {
      await sslPaysLater(attemptId);
      return sslIpn(shop, { status: 'VALID', tran_id: attemptId });
    };
    for (const outcome of ['fail', 'cancel'] as const) {
      const order = await placeOnline(shop, 'sslcommerz');
      await returnTo(
        shop,
        'sslcommerz',
        order.attempt.id,
        await sslCustomer(order.attempt.id, outcome),
      );
      // A notice the gateway does not back changes nothing
      await sslIpn(shop, { status: 'VALID', tran_id: order.attempt.id });
      expect((await attemptOf(order.attempt.id)).status).toBe(
        outcome === 'fail' ? 'FAILED' : 'CANCELLED',
      );
      expect((await pay(order.attempt.id)).status).toBe(200);
      expect(await attemptOf(order.attempt.id)).toMatchObject({
        status: 'PAID',
        failure_reason: null,
      });
      expect((await saleOf(order.sale.id)).payment_status).toBe('paid');
    }
    // Expired
    const late = await placeOnline(shop, 'sslcommerz');
    await pipeline.reconcile(hourAfter(late.attempt.created_at, 25 * 60));
    expect((await attemptOf(late.attempt.id)).status).toBe('EXPIRED');
    await pay(late.attempt.id);
    expect((await attemptOf(late.attempt.id)).status).toBe('PAID');

    // A cancelled order: the money is flagged for refund, not put on it
    const closed = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      closed.attempt.id,
      await sslCustomer(closed.attempt.id, 'fail'),
    );
    await sales.updateOnlineOrderStatus(
      closed.sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.actor.userId,
    );
    await pay(closed.attempt.id);
    expect(await attemptOf(closed.attempt.id)).toMatchObject({
      status: 'PAID',
      failure_reason: 'ORDER_CLOSED',
    });
    expect((await saleOf(closed.sale.id)).payments).toEqual([]);

    // Paid twice: the second is flagged, one settled attempt per order
    const twice = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      twice.attempt.id,
      await sslCustomer(twice.attempt.id, 'cancel'),
    );
    await publicPost(shop, '/payments/start', {
      order: twice.sale.sale_number,
      phone: twice.phone,
      gateway: 'sslcommerz',
    });
    const second = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: twice.sale.id, status: 'REDIRECTED' },
    });
    await returnTo(shop, 'sslcommerz', second.id, await sslCustomer(second.id));
    await pay(twice.attempt.id);
    expect(await attemptOf(twice.attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'DUPLICATE_PAYMENT',
    });
    expect((await saleOf(twice.sale.id)).payments).toHaveLength(1);
    // Already decided: a further notice does not ask again or audit twice
    const before = (await checksOf(twice.attempt.id)).length;
    await sslIpn(shop, { status: 'VALID', tran_id: twice.attempt.id });
    expect(await checksOf(twice.attempt.id)).toHaveLength(before);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.duplicate' },
      }),
    ).toBe(1);
  });

  it('[BE-SPAY-402] {PaymentPipelineService.handleIpn} (failure) repeated notices for a closed attempt stop reaching the gateway after the hourly limit, and are still logged', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt } = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      attempt.id,
      await sslCustomer(attempt.id, 'fail'),
    );
    const sent = CLOSED_IPN_CHECKS_PER_HOUR + 3;
    for (let i = 0; i < sent; i++) {
      expect(
        (await sslIpn(shop, { status: 'VALID', tran_id: attempt.id })).status,
      ).toBe(200);
    }
    expect(
      (await checksOf(attempt.id)).filter((c) => c.source === 'IPN'),
    ).toHaveLength(CLOSED_IPN_CHECKS_PER_HOUR);
    expect(
      await db.paymentWebhookLog.count({ where: { attempt_id: attempt.id } }),
    ).toBe(sent);
  });

  it('[BE-SPAY-403] {PaymentPipelineService.purgeOldChecks} (happy-path) every check is kept with its time, source, hint, redacted answer and result, without secrets or buyer details, for 90 days', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    const { attempt, sale, response, phone } = await placeOnline(shop, 'bkash');
    await pipeline.reconcile(hourAfter(attempt.created_at, 2.5));
    await returnTo(
      shop,
      'bkash',
      attempt.id,
      await bkashCustomer(response.body.payment.redirect_url),
    );
    const checks = await checksOf(attempt.id);
    expect(
      checks.map((c) => [c.source, c.hint, c.gateway_status, c.result_status]),
    ).toEqual([
      ['RECHECK', null, 'PENDING', 'REDIRECTED'],
      ['RETURN', 'PAID', 'PAID', 'PAID'],
    ]);
    expect(checks[1].answer).toMatchObject({ transactionStatus: 'Completed' });
    const stored = JSON.stringify(checks, (_k, v) =>
      typeof v === 'bigint' ? String(v) : (v as unknown),
    );
    expect(stored).not.toContain(BKASH_SECRET);
    expect(stored).not.toContain(phone);
    // Staff see them newest first by time (the recheck above ran with a clock 2.5 minutes ahead)
    const summary = await orders.summary(shop.id, sale.id);
    expect(summary.attempts[0].checks.map((c) => c.source)).toEqual([
      'RECHECK',
      'RETURN',
    ]);
    await db.paymentCheck.update({
      where: { id: checks[0].id },
      data: { checked_at: new Date(Date.now() - 91 * 86_400_000) },
    });
    await db.paymentCheck.update({
      where: { id: checks[1].id },
      data: { checked_at: new Date(Date.now() - 89 * 86_400_000) },
    });
    expect(await pipeline.purgeOldChecks()).toEqual({ deleted: 1 });
    expect((await checksOf(attempt.id)).map((c) => c.id)).toEqual([
      checks[1].id,
    ]);
  });

  it('[BE-SPAY-404] {PaymentRefundService.reconcilePending} (failure) a refund whose status cannot be asked is asked again only after 5 minutes, although the job runs every minute', async () => {
    const shop = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { attempt } = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      attempt.id,
      await sslCustomer(attempt.id),
    );
    const refund = await db.paymentRefund.create({
      data: {
        consumer_id: shop.id,
        attempt_id: attempt.id,
        amount: 1,
        gateway_ref: 'REF-DOWN',
      },
    });
    await db.$executeRaw`UPDATE "payment_refunds" SET "updated_at" = (now() AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "id" = ${refund.id}`;
    ssl.state.failNext = 1;
    expect(await refunds.reconcilePending()).toMatchObject({ checked: 1 });
    expect(
      await refunds.reconcilePending(new Date(Date.now() + 60_000)),
    ).toMatchObject({ checked: 0 });
    expect(
      await refunds.reconcilePending(new Date(Date.now() + 6 * 60_000)),
    ).toMatchObject({ checked: 1 });
    await db.paymentRefund.delete({ where: { id: refund.id } });
  });

  it("[BE-SPAY-406] {PaymentPipelineService.payHeld} (cross-tenant) one shop's claim holds nothing for another shop", async () => {
    const shop = await payShop();
    const other = await payShop();
    await turnOn(shop, 'sslcommerz');
    const { sale, attempt } = await placeOnline(shop, 'sslcommerz');
    await returnTo(shop, 'sslcommerz', attempt.id, await ssl_fail(attempt.id));
    expect(await pipeline.payHeld(shop.id, sale.id)).toBe(true);
    expect(await pipeline.payHeld(other.id, sale.id)).toBe(false);
  });

  // ---------------------------------------------------------------- bKash instant payment notification (Amazon SNS)

  const signer = snsSigner();
  const snsCalls: string[] = [];
  const fakeSns = (subscribeStatus = 200) => {
    snsCalls.length = 0;
    return jest
      .spyOn(context.moduleRef.get(SnsHttp, { strict: false }), 'get')
      .mockImplementation((url: URL) => {
        snsCalls.push(url.href);
        return Promise.resolve(
          url.pathname.endsWith('.pem')
            ? { status: 200, text: signer.certificate }
            : { status: subscribeStatus, text: '<ok/>' },
        );
      });
  };
  const bkashNotice = async (shop: Shop, body: unknown) => {
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'BKASH' },
    });
    // Exactly as SNS posts it: JSON text, labelled text/plain
    return request(app.getHttpServer())
      .post(`/api/v1/public/pay/bkash/${row.webhook_token}/ipn`)
      .set('Content-Type', 'text/plain; charset=UTF-8')
      .send(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const confirmedByCustomer = (paymentID: string) =>
    fetch(`${bkash.origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentID }),
    });
  const message = (attemptId: string) => ({
    dateTime: '20261202100000',
    debitMSISDN: '8801700000001',
    trxID: '4J420ANOXC',
    transactionStatus: 'Completed',
    amount: '1080',
    currency: 'BDT',
    merchantInvoiceNumber: attemptId,
  });
  const subscription = () =>
    signer.envelope({
      Type: 'SubscriptionConfirmation',
      Token: 'abc123',
      Message: 'You have chosen to subscribe to the topic.',
      SubscribeURL:
        'https://sns.ap-southeast-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=arn:aws:sns:ap-southeast-1:354285753755:bpt_01823072645&Token=abc123',
    });

  it('[BE-SPAY-410] {BkashSnsService.confirm} (happy-path) {PaymentPipelineService.logNotice} (happy-path) {PaymentPipelineService.noticeShop} (happy-path) a signed subscription confirmation is acknowledged by visiting its SubscribeURL; a refusal asks Amazon to send it again', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    fakeSns();
    const body = subscription();
    expect((await bkashNotice(shop, body)).status).toBe(200);
    expect(snsCalls).toEqual([
      signer.certUrl,
      new URL(String((body as Record<string, unknown>).SubscribeURL)).href,
    ]);
    const log = await db.paymentWebhookLog.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(log.body).toMatchObject({
      type: 'SubscriptionConfirmation',
      confirmed: true,
    });
    jest.restoreAllMocks();
    fakeSns(500);
    const refused = await bkashNotice(shop, subscription());
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({
      statusCode: 503,
      message: 'The subscription could not be confirmed.',
    });
  });

  it('[BE-SPAY-411] {BkashSnsService.verify} (happy-path) {PaymentPipelineService.handleIpn} (happy-path) a signed payment notification, with Message as JSON text or as an object, makes the server ask bKash and record the payment, keeping no payer number', async () => {
    const shop = await payShop();
    await turnOn(shop, 'bkash');
    fakeSns();
    for (const asText of [true, false]) {
      const { attempt, sale } = await placeOnline(shop, 'bkash');
      await confirmedByCustomer(attempt.gateway_ref!); // paid in bKash, the browser never came back
      const body = signer.envelope({
        Message: asText
          ? JSON.stringify(message(attempt.id))
          : message(attempt.id),
        SignatureVersion: asText ? '1' : '2',
      });
      expect((await bkashNotice(shop, body)).status).toBe(200);
      expect(await attemptOf(attempt.id)).toMatchObject({ status: 'PAID' });
      expect((await saleOf(sale.id)).payment_status).toBe('paid');
      const log = await db.paymentWebhookLog.findFirstOrThrow({
        where: { attempt_id: attempt.id },
      });
      expect(log.verified).toBe(true);
      expect(JSON.stringify(log.body)).not.toContain('8801700000001');
      expect((await checksOf(attempt.id))[0]).toMatchObject({
        source: 'IPN',
        result_status: 'PAID',
      });
    }
  });

  it('[BE-SPAY-412] {BkashSnsService.verify} (failure) {BkashSnsService.confirm} (failure) {PaymentPipelineService.noticeShop} (failure) {PaymentPipelineService.logNotice} (cross-tenant) an unsigned, tampered or foreign-hosted notice is refused without a lookup, nothing outside SNS is ever fetched, and a signed lie pays nothing', async () => {
    const shop = await payShop();
    const other = await payShop();
    await turnOn(shop, 'bkash');
    const { attempt, sale } = await placeOnline(shop, 'bkash');
    await confirmedByCustomer(attempt.gateway_ref!);
    fakeSns();
    const good = () =>
      signer.envelope({ Message: JSON.stringify(message(attempt.id)) });
    const tampered = {
      ...good(),
      Message: JSON.stringify({ ...message(attempt.id), amount: '1' }),
    };
    const refused = await bkashNotice(shop, tampered);
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      statusCode: 403,
      message: 'The notification signature is not valid.',
      error: 'Forbidden',
    });
    for (const url of [
      'https://evil.example/SimpleNotificationService-abc.pem',
      'https://sns.s3.amazonaws.com/SimpleNotificationService-abc.pem',
      'http://sns.ap-southeast-1.amazonaws.com/SimpleNotificationService-abc.pem',
      'https://127.0.0.1/SimpleNotificationService-abc.pem',
    ]) {
      snsCalls.length = 0;
      const foreign = await bkashNotice(shop, {
        ...good(),
        SigningCertURL: url,
      });
      expect(foreign.status).toBe(403);
      expect(snsCalls).toEqual([]);
    }
    // A signed confirmation that points somewhere else is not visited
    snsCalls.length = 0;
    const away = await bkashNotice(
      shop,
      signer.envelope({
        Type: 'SubscriptionConfirmation',
        Token: 'abc',
        SubscribeURL: 'https://evil.example/?Action=ConfirmSubscription',
      }),
    );
    expect(away.status).toBe(503);
    // Nothing but (perhaps) the certificate, which may already be kept: never the foreign address
    expect(snsCalls.filter((url) => url !== signer.certUrl)).toEqual([]);
    // Not an SNS message at all
    const plain = await bkashNotice(shop, 'paymentID=x&status=success');
    expect(plain.status).toBe(400);
    expect(plain.body.message).toBe(
      'This address only takes bKash payment notifications.',
    );
    // An unknown address is a 404 before anything is read or fetched
    snsCalls.length = 0;
    const unknown = await request(app.getHttpServer())
      .post(`/api/v1/public/pay/bkash/${'x'.repeat(30)}/ipn`)
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify(good()));
    expect(unknown.status).toBe(404);
    expect(snsCalls).toEqual([]);
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    expect(await checksOf(attempt.id)).toEqual([]);
    expect(
      await db.paymentWebhookLog.count({ where: { consumer_id: other.id } }),
    ).toBe(0);

    // A signed notice for a payment bKash has not got pays nothing
    const unpaid = await placeOnline(shop, 'bkash');
    await bkashNotice(
      shop,
      signer.envelope({ Message: JSON.stringify(message(unpaid.attempt.id)) }),
    );
    expect((await attemptOf(unpaid.attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(unpaid.sale.id)).payments).toEqual([]);
    expect((await saleOf(sale.id)).payments).toEqual([]);
  });

  // ---------------------------------------------------------------- cancelling a paid web order (D-120)

  /** A web order paid through SSLCommerz and confirmed (stock held), plus staff with the keys a cancel needs */
  async function paidConfirmed(shop: Shop) {
    await turnOn(shop, 'sslcommerz');
    const placed = await placeOnline(shop, 'sslcommerz');
    await returnTo(
      shop,
      'sslcommerz',
      placed.attempt.id,
      await sslCustomer(placed.attempt.id),
    );
    await sales.updateOnlineOrderStatus(
      placed.sale.id,
      { status: 'CONFIRMED' } as never,
      shop.id,
      shop.actor.userId,
    );
    const staff = async (permissions: string[]) => {
      const user = await shop.tenant.user(permissions as never[]);
      return api(app).as({
        id: user.id,
        email: user.email,
        consumer_id: shop.id,
      });
    };
    return {
      ...placed,
      handler: await staff([
        'sales',
        'online_store.orders',
        'online_store.orders.view',
      ]),
      refunder: await staff([
        'sales',
        'online_store.orders',
        'online_store.orders.view',
        'online_store.payments.refund',
      ]),
    };
  }
  const cancelUrl = (saleId: number) =>
    `/consumer/sales/online-orders/${saleId}/status`;
  const MONEY_HINT = /paid on it\. Choose what to do with the money/;

  it('[BE-OCAN-100] {OnlineOrderCancelService.updateStatus} (failure) cancelling a web order with money on it without the refund choice is refused with a readable message and changes nothing', async () => {
    const shop = await payShop();
    const order = await paidConfirmed(shop);
    const refused = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
    });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(MONEY_HINT);
    expect(refused.body.message).toContain('৳');
    const after = await db.sale.findUniqueOrThrow({
      where: { id: order.sale.id },
    });
    expect(after.online_order_status).toBe('CONFIRMED');
    expect(await db.paymentRefund.count()).toBe(0);
    expect(await db.onlineOrderCancellation.count()).toBe(0);
    // An unknown choice is a validation error, not a way round
    const junk = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'MAYBE',
    });
    expect(junk.status).toBe(400);
    // Another status needs no choice
    const moved = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'PROCESSING',
    });
    expect(moved.status).toBe(200);
  });

  it('[BE-OCAN-101] {OnlineOrderCancelService.updateStatus} {OnlineOrderCancelService.preview} (happy-path) cancel and refund to the gateway: the order is cancelled, stock back, one refund of what was paid is sent, it is recorded, and a repeated request refunds nothing more', async () => {
    const shop = await payShop();
    const order = await paidConfirmed(shop);
    const total = Number(
      (await db.sale.findUniqueOrThrow({ where: { id: order.sale.id } }))
        .total_amount,
    );
    const preview = await order.refunder.get(
      `/consumer/sales/online-orders/${order.sale.id}/cancel-preview`,
    );
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      is_web: true,
      needs_choice: true,
      received_amount: total,
      can_refund_permission: true,
      gateway: { label: 'SSLCommerz', can_refund: true, amount_left: total },
    });
    const done = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'REFUND_TO_GATEWAY',
    });
    expect(done.status).toBe(200);
    expect(done.body.online_order_status).toBe('CANCELLED');
    expect(done.body.cancellation).toMatchObject({
      choice: 'REFUND_TO_GATEWAY',
      received_amount: total,
      other_amount: 0,
      refund: { status: 'PENDING', amount: total },
    });
    const rows = await db.paymentRefund.findMany();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(total);
    expect(rows[0].return_id).toBeNull();
    const record = await db.onlineOrderCancellation.findFirstOrThrow();
    expect(record).toMatchObject({
      choice: 'REFUND_TO_GATEWAY',
      sale_id: order.sale.id,
      refund_status: 'PENDING',
      refund_id: rows[0].id,
    });
    expect((await attemptOf(order.attempt.id)).status).toBe('REFUNDED');
    expect(
      await db.storeAuditLog.count({
        where: { action: 'order.cancelled_refund_requested' },
      }),
    ).toBe(1);
    // The held stock went back with the cancel
    const batch = await db.inventoryBatch.findUniqueOrThrow({
      where: { id: shop.batchId },
    });
    expect(Number(batch.reserved_quantity)).toBe(0);

    // The same request again (a double click, a retry): nothing more is refunded or recorded
    const again = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'REFUND_TO_GATEWAY',
    });
    expect(again.status).toBe(200);
    expect(again.body.cancellation).toBeNull();
    expect(await db.paymentRefund.count()).toBe(1);
    expect(await db.onlineOrderCancellation.count()).toBe(1);
    // A refunded order is not reopened: its money has gone back
    const reopen = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CONFIRMED',
    });
    expect(reopen.status).toBe(409);
    expect(reopen.body.message).toContain('refunded, so it can');
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: order.sale.id } }))
        .online_order_status,
    ).toBe('CANCELLED');
  });

  it('[BE-OCAN-102] {OnlineOrderCancelService.updateStatus} (permission) without the refund permission a refund choice is refused, and cancel without a refund works only as a recorded choice', async () => {
    const shop = await payShop();
    const order = await paidConfirmed(shop);
    const denied = await order.handler.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'REFUND_TO_GATEWAY',
    });
    expect(denied.status).toBe(403);
    expect(denied.body.message).toContain(
      'permission to refund online payments',
    );
    expect(denied.body.message).toContain('cancel it without a refund');
    expect(await db.paymentRefund.count()).toBe(0);
    const preview = await order.handler.get(
      `/consumer/sales/online-orders/${order.sale.id}/cancel-preview`,
    );
    expect(preview.body.can_refund_permission).toBe(false);

    const cancelled = await order.handler.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'NO_REFUND',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.cancellation).toMatchObject({
      choice: 'NO_REFUND',
      refund: null,
    });
    expect(await db.paymentRefund.count()).toBe(0);
    expect((await attemptOf(order.attempt.id)).status).toBe('PAID');
    const record = await db.onlineOrderCancellation.findFirstOrThrow();
    expect(record).toMatchObject({ choice: 'NO_REFUND', refund_status: null });
    expect(record.user_id).not.toBeNull();
    const audit = await db.storeAuditLog.findFirstOrThrow({
      where: { action: 'order.cancelled_without_refund' },
    });
    expect(audit.user_id).toBe(record.user_id);
    expect(audit.entity_id).toBe(String(order.sale.id));
    // Money was only recorded as not refunded: the order may be reopened by staff who chose that
    const reopen = await order.handler.patch(cancelUrl(order.sale.id), {
      status: 'CONFIRMED',
    });
    expect(reopen.status).toBe(200);
  });

  it('[BE-OCAN-103] {OnlineOrderCancelService.updateStatus} (failure) a gateway that cannot refund tells staff to use its panel; a gateway that is down leaves the order cancelled and a refund staff can retry', async () => {
    const shop = await payShop();
    const order = await paidConfirmed(shop);
    await db.paymentAttempt.update({
      where: { id: order.attempt.id },
      data: { gateway: 'AAMARPAY' },
    });
    const panel = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'REFUND_TO_GATEWAY',
    });
    expect(panel.status).toBe(400);
    expect(panel.body.message).toMatch(/refunds are done in the .* panel/);
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: order.sale.id } }))
        .online_order_status,
    ).toBe('CONFIRMED');
    const preview = await order.refunder.get(
      `/consumer/sales/online-orders/${order.sale.id}/cancel-preview`,
    );
    expect(preview.body.gateway).toMatchObject({ can_refund: false });
    await db.paymentAttempt.update({
      where: { id: order.attempt.id },
      data: { gateway: 'SSLCOMMERZ' },
    });
    ssl.state.failNext = 3;
    const down = await order.refunder.patch(cancelUrl(order.sale.id), {
      status: 'CANCELLED',
      refund_choice: 'REFUND_TO_GATEWAY',
    });
    expect(down.status).toBe(200);
    expect(down.body.online_order_status).toBe('CANCELLED');
    expect(down.body.cancellation.refund.status).toBe('FAILED');
    const failed = await db.paymentRefund.findFirstOrThrow();
    expect(failed.status).toBe('FAILED');
    ssl.state.failNext = 0;
    expect(await refunds.retry(shop.id, failed.id, shop.actor)).toMatchObject({
      status: 'PENDING',
    });
    expect(await db.paymentRefund.count()).toBe(1);
  });

  it('[BE-OCAN-104] {OnlineOrderCancelService.updateStatus} (happy-path) points the customer spent on a web order are given back once on cancel; an order paid in cash on delivery needs no choice; a hand-entered online order is cancelled as before', async () => {
    const shop = await payShop();
    const cod = await place(shop, orderBody(shop));
    expect(cod.status).toBe(201);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: cod.body.order_number },
    });
    const user = await shop.tenant.user([
      'sales',
      'online_store.orders',
      'online_store.orders.view',
    ] as never[]);
    const staff = api(app).as({
      id: user.id,
      email: user.email,
      consumer_id: shop.id,
    });
    // Points spent on the order: a credit line and the customer's ledger
    const customer = await db.customer.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    await db.sale.update({
      where: { id: sale.id },
      data: {
        customer_id: customer.id,
        received_amount: 50,
        payment_status: 'partial',
      },
    });
    await db.salePayment.create({
      data: { sale_id: sale.id, payment_method: 'CREDIT', amount: 50 },
    });
    const preview = await staff.get(
      `/consumer/sales/online-orders/${sale.id}/cancel-preview`,
    );
    expect(preview.body).toMatchObject({
      needs_choice: false,
      received_amount: 0,
      points_to_return: 5000,
    });
    const first = await staff.patch(cancelUrl(sale.id), {
      status: 'CANCELLED',
    });
    expect(first.status).toBe(200);
    expect(first.body.cancellation).toMatchObject({
      points_returned: 5000,
      refund: null,
    });
    const ledger = () =>
      db.rewardsPointTransaction.findMany({
        where: { reference: `CANCEL-CREDIT-REFUND-${sale.id}` },
      });
    expect(await ledger()).toHaveLength(1);
    expect(
      (
        await db.customerRewardsPoints.findUniqueOrThrow({
          where: { customer_id: customer.id },
        })
      ).total_points,
    ).toBe(5000);
    // Reopening is refused: the points are back, and the order would use them twice
    const reopen = await staff.patch(cancelUrl(sale.id), { status: 'PENDING' });
    expect(reopen.status).toBe(409);
    expect(reopen.body.message).toContain('reward points were given back');
    // Cancelling again gives nothing more back
    await staff.patch(cancelUrl(sale.id), { status: 'CANCELLED' });
    expect(await ledger()).toHaveLength(1);

    // A hand-entered online order (not from the website) keeps the old behaviour: no choice asked, nothing refunded
    const manual = await place(shop, orderBody(shop));
    const manualSale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: manual.body.order_number },
    });
    await db.onlineOrderMeta.update({
      where: { sale_id: manualSale.id },
      data: { source: 'POS' },
    });
    await db.salePayment.create({
      data: { sale_id: manualSale.id, payment_method: 'CASH', amount: 100 },
    });
    await db.sale.update({
      where: { id: manualSale.id },
      data: { received_amount: 100, payment_status: 'partial' },
    });
    const plain = await staff.patch(cancelUrl(manualSale.id), {
      status: 'CANCELLED',
    });
    expect(plain.status).toBe(200);
    expect(plain.body.cancellation).toBeNull();
    expect(await db.onlineOrderCancellation.count()).toBe(1);
  });
});
