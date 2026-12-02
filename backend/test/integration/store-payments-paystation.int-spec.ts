import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { ConfigService } from '../../src/config/config.service';
import { GatewaySlug } from '../../src/store/payments/gateway-adapter';
import { PaymentGatewaysService } from '../../src/store/payments/payment-gateways.service';
import { PaymentPipelineService } from '../../src/store/payments/payment-pipeline.service';
import { signStoreHost } from '../../src/store/store-host';
import { StoreService } from '../../src/store/store.service';
import { purchaseEventId } from '../../src/store/tracking/purchase-event';
import { startPaystationMock } from '../payment-mocks/paystation-mock';
import {
  createBatch,
  createCategory,
  createTenant,
  createVariant,
  seedPermissionCatalog,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { findViolations } from '../helpers/invariants';

const slug = 'paystation' as const;
const SECRET = 'paystation-password-SECRET-9966';

describe('online store payments III: PayStation (real Postgres, gateway mock)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let mock: Awaited<ReturnType<typeof startPaystationMock>>;
  let gateways: PaymentGatewaysService;
  let pipeline: PaymentPipelineService;
  let consumers: ConsumerService;
  let sales: SalesService;
  let config: ConfigService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    mock = await startPaystationMock({ password: SECRET, ipn: 'off' });
    process.env.PAYSTATION_SANDBOX_URL = mock.origin;
    context = await createTestApp();
    app = context.app;
    const listening = (app.getHttpServer().address() as { port: number }).port;
    process.env.PUBLIC_API_URL = `http://127.0.0.1:${listening}`;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    gateways = get(PaymentGatewaysService);
    pipeline = get(PaymentPipelineService);
    consumers = get(ConsumerService);
    sales = get(SalesService);
    config = get(ConfigService);
    secret = config.storeInternalSecret;
  });
  // A failed beforeAll leaves some of these unset; every one still has to be closed or Jest never exits (open mock servers)
  afterAll(async () => {
    try {
      await context?.app.close();
    } finally {
      await mock?.close();
      delete process.env.PAYSTATION_SANDBOX_URL;
      delete process.env.PUBLIC_API_URL;
      await disconnect();
    }
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
    mock.state.ipn = 'off';
    mock.state.failNext = 0;
    mock.payments.clear();
    mock.ipnTargets.clear();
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

  /** Credentials saved, tested and turned on */
  async function turnOn(shop: Shop, slug: GatewaySlug) {
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: FIELDS() },
      shop.actor,
    );
    expect(await gateways.test(shop.id, slug, shop.actor)).toMatchObject({
      ok: true,
    });
    await gateways.update(shop.id, slug, { enabled: true }, shop.actor);
  }
  const webhookOf = async (shop: Shop, slug: GatewaySlug) => {
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'PAYSTATION' },
    });
    return {
      token: row.webhook_token,
      url: `${process.env.PUBLIC_API_URL}/api/v1/public/pay/${slug}/${row.webhook_token}/ipn`,
    };
  };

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
  async function placeOnline(shop: Shop, slug: GatewaySlug) {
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
  const returnTo = (
    shop: Shop,
    gateway: GatewaySlug,
    attempt: string,
    params: Record<string, string>,
  ) => publicPost(shop, '/payments/return', { gateway, attempt, params });
  const FIELDS = () => ({
    merchant_id: mock.creds.merchant_id,
    password: SECRET,
  });
  const viaLocation = (response: Response) =>
    Object.fromEntries(
      new URL(response.headers.get('location')!).searchParams,
    ) as Record<string, string>;
  type Outcome = 'success' | 'fail' | 'cancel';
  /** What the customer does on PayStation's page, and what their browser carries back to the shop */
  async function customer(attemptId: string, outcome: Outcome = 'success') {
    const p = mock.payments.get(attemptId)!;
    const page = await fetch(`${mock.origin}/done/${p.checkout}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ outcome }).toString(),
    });
    return viaLocation(page);
  }
  /** The customer pays (or not) on the gateway side and never comes back: a closed browser */
  const gatewaySide = (
    attemptId: string,
    outcome: Outcome = 'success',
    extra: Record<string, string> = {},
  ) =>
    fetch(`${mock.origin}/__mock/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        invoice_number: attemptId,
        outcome,
        ...extra,
      }).toString(),
    });
  /** PayStation's notice: JSON, successful payments only */
  const notice = (token: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/public/pay/${slug}/${token}/ipn`)
      .send(body);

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

  // ---------------------------------------------------------------- the shared scenarios (as D-099, for PayStation)

  const t = (k: number) => `[BE-SPAY-${510 + k}]`;

  it(`${t(0)} {PaymentGatewaysService.saveCredentials} (happy-path) the required fields drive the form, keys are sealed and write-only, and the gateway turns On only after a passing test`, async () => {
    const shop = await payShop();
    const before = await gateways.overview(shop.id);
    const card = before.gateways.find((g) => g.gateway === slug)!;
    expect(card.label).toBe('PayStation');
    expect(card.fields.map((f) => [f.name, f.kind])).toEqual([
      ['merchant_id', 'text'],
      ['password', 'secret'],
    ]);
    expect(card.webhook.setup).toBe('ask-support');
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: FIELDS() },
      shop.actor,
    );
    await expect(
      gateways.update(shop.id, slug, { enabled: true }, shop.actor),
    ).rejects.toThrow();
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'PAYSTATION' },
    });
    expect(row.credentials_enc).toMatch(/^v1\./);
    expect(row.credentials_enc).not.toContain(SECRET);
    expect(JSON.stringify(row.credentials_hint)).not.toContain(SECRET);
    const overview = await gateways.overview(shop.id);
    expect(JSON.stringify(overview)).not.toContain(SECRET);
    expect(
      overview.gateways
        .find((g) => g.gateway === slug)!
        .fields.find((f) => f.name === 'password')!.hint,
    ).toBe(`••••${SECRET.slice(-4)}`);
    expect(await gateways.test(shop.id, slug, shop.actor)).toMatchObject({
      ok: true,
    });
    const on = await gateways.update(
      shop.id,
      slug,
      { enabled: true },
      shop.actor,
    );
    expect(on.gateways.find((g) => g.gateway === slug)!.enabled).toBe(true);
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: { password: 'wrong-secret-WRONGVALUE' } },
      shop.actor,
    );
    const bad = await gateways.test(shop.id, slug, shop.actor);
    expect(bad).toMatchObject({
      ok: false,
      message: 'Wrong merchant ID or password.',
    });
    expect(JSON.stringify(bad)).not.toContain('wrong-secret-WRONGVALUE');
  });

  it(`${t(1)} {PaymentPipelineService.handleReturn} (happy-path) a test payment: the customer pays and returns, the server asks the gateway, records one gateway payment and marks the order paid; a refresh changes nothing`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { response, sale, attempt } = await placeOnline(shop, slug);
    expect(response.body.payment).toMatchObject({
      status: 'REDIRECT',
      message: null,
    });
    expect(attempt).toMatchObject({
      gateway: 'PAYSTATION',
      mode: 'SANDBOX',
      status: 'REDIRECTED',
    });
    expect(attempt.gateway_ref).toBe(attempt.id);
    expect(Number(attempt.amount)).toBe(1080);
    // PayStation was asked in whole taka, with our attempt as the invoice
    expect(mock.payments.get(attempt.id)).toMatchObject({ amount: '1080.00' });
    const params = await customer(attempt.id);
    expect(params).toMatchObject({
      status: 'Successful',
      invoice_number: attempt.id,
    });
    const first = await returnTo(shop, slug, attempt.id, params);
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
    expect((await returnTo(shop, slug, attempt.id, params)).body.status).toBe(
      'PAID',
    );
    const paid = await saleOf(sale.id);
    expect(paid.payment_status).toBe('paid');
    expect(Number(paid.received_amount)).toBe(1080);
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments[0]).toMatchObject({
      payment_method: 'ONLINE_GATEWAY',
    });
    expect(paid.payments[0].reference).toMatch(/^PayStation PS\S+/);
    const done = await attemptOf(attempt.id);
    expect(done).toMatchObject({ status: 'PAID', failure_reason: null });
    expect(done.verified_at).not.toBeNull();
    expect(JSON.stringify(done.raw_last)).not.toContain(SECRET);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'payment.paid' },
      }),
    ).toBe(1);
  });

  it(`${t(2)} {PaymentPipelineService.handleReturn} (failure) a failed payment and a cancelled one never pay the order, say so in plain words, and the customer may try again`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const failed = await placeOnline(shop, slug);
    const failedBack = await returnTo(
      shop,
      slug,
      failed.attempt.id,
      await customer(failed.attempt.id, 'fail'),
    );
    expect(failedBack.body).toMatchObject({
      status: 'FAILED',
      message: 'The payment did not go through.',
      can_retry: true,
    });
    const cancelled = await placeOnline(shop, slug);
    const cancelledBack = await returnTo(
      shop,
      slug,
      cancelled.attempt.id,
      await customer(cancelled.attempt.id, 'cancel'),
    );
    expect(cancelledBack.body).toMatchObject({
      status: 'CANCELLED',
      message: 'You cancelled the payment.',
      can_retry: true,
    });
    for (const o of [failed, cancelled]) {
      expect((await saleOf(o.sale.id)).payments).toEqual([]);
      expect((await saleOf(o.sale.id)).payment_status).toBe('due');
    }
    const retry = await publicPost(shop, '/payments/start', {
      order: failed.sale.sale_number,
      phone: failed.phone,
      gateway: slug,
    });
    expect(retry.status).toBe(200);
    const second = await db.paymentAttempt.findFirstOrThrow({
      where: { sale_id: failed.sale.id, status: 'REDIRECTED' },
    });
    // a retry is a new invoice: PayStation refuses a repeated one
    expect(second.id).not.toBe(failed.attempt.id);
    expect(
      (await returnTo(shop, slug, second.id, await customer(second.id))).body
        .status,
    ).toBe('PAID');
    expect((await saleOf(failed.sale.id)).payment_status).toBe('paid');
  });

  it(`${t(3)} {PaymentPipelineService.handleReturn} (failure) a forged "paid" return for a payment nobody made pays nothing, and one naming another attempt is not even a hint`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const forged = await placeOnline(shop, slug);
    const claim = await returnTo(shop, slug, forged.attempt.id, {
      status: 'success',
      invoice_number: forged.attempt.id,
      trx_id: 'FAKE123',
    });
    expect(claim.body.status).not.toBe('PAID');
    expect((await saleOf(forged.sale.id)).payments).toEqual([]);
    expect((await saleOf(forged.sale.id)).payment_status).toBe('due');
    const other = await placeOnline(shop, slug);
    await gatewaySide(other.attempt.id);
    const swapped = await returnTo(shop, slug, forged.attempt.id, {
      invoice_number: other.attempt.id,
      status: 'success',
    });
    expect(swapped.body.status).not.toBe('PAID');
    expect((await saleOf(forged.sale.id)).payments).toEqual([]);
    expect((await saleOf(other.sale.id)).payments).toEqual([]);
  });

  it(`${t(4)} {PaymentPipelineService.settle} (happy-path) the notice arriving before the browser, and the notice and the return at the same moment, make one payment`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { token, url } = await webhookOf(shop, slug);
    const card = (await gateways.overview(shop.id)).gateways.find(
      (g) => g.gateway === slug,
    )!;
    expect(card.webhook).toEqual({ setup: 'ask-support', url });
    // PayStation support is given this address; the mock posts to it
    mock.ipnTargets.set('default', url);
    mock.state.ipn = 'before-return';
    const first = await placeOnline(shop, slug);
    const params = await customer(first.attempt.id);
    await waitFor(
      async () => (await attemptOf(first.attempt.id)).status === 'PAID',
    );
    expect(
      (await returnTo(shop, slug, first.attempt.id, params)).body.status,
    ).toBe('PAID');
    expect((await saleOf(first.sale.id)).payments).toHaveLength(1);
    const logs = await db.paymentWebhookLog.findMany({
      where: { consumer_id: shop.id },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      gateway: 'PAYSTATION',
      attempt_id: first.attempt.id,
      verified: true,
    });
    expect(JSON.stringify(logs[0].body)).not.toContain(SECRET);

    mock.state.ipn = 'off';
    const second = await placeOnline(shop, slug);
    const params2 = await customer(second.attempt.id);
    const body = {
      invoice_number: second.attempt.id,
      trx_status: 'Success',
      trx_id: 'PSX1',
      trx_amount: 1080,
      payment_method: 'bKash',
    };
    const results = await Promise.all([
      returnTo(shop, slug, second.attempt.id, params2),
      notice(token, body),
      returnTo(shop, slug, second.attempt.id, params2),
      notice(token, body),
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

  it(`${t(5)} {PaymentPipelineService.reconcile} (happy-path) a closed browser is recovered by the recheck job at about 2 minutes; an unpaid attempt follows the schedule up to 24 hours, then expires`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const paid = await placeOnline(shop, slug);
    const unpaid = await placeOnline(shop, slug);
    await gatewaySide(paid.attempt.id);
    const start = paid.attempt.created_at.getTime();
    const at = (minutes: number) =>
      pipeline.reconcile(new Date(start + minutes * 60_000));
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
    expect((await at(4.5)).checked).toBe(0);
    expect((await at(5.5)).checked).toBe(1);
    expect((await at(6.5)).checked).toBe(0);
    expect((await at(75)).checked).toBe(1);
    expect((await at(76)).checked).toBe(0);
    expect(await at(25 * 60)).toMatchObject({ checked: 1, expired: 1 });
    expect((await attemptOf(unpaid.attempt.id)).status).toBe('EXPIRED');
    expect(await saleOf(unpaid.sale.id)).toMatchObject({
      online_order_status: 'PENDING',
      payment_status: 'due',
    });
  });

  it(`${t(6)} {PaymentPipelineService.settle} (failure) an amount the gateway reports that is not the amount asked is rejected and flagged, never recorded`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { sale, attempt } = await placeOnline(shop, slug);
    const params = await customer(attempt.id);
    await gatewaySide(attempt.id, 'success', { report_amount: '10.00' });
    const result = await returnTo(shop, slug, attempt.id, params);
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

  it(`${t(7)} {PaymentPipelineService.settle} (failure) a gateway that is down leaves the attempt open for the next check, with no gateway message or secret`, async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { attempt, sale } = await placeOnline(shop, slug);
    const params = await customer(attempt.id);
    mock.state.failNext = 1;
    const down = await returnTo(shop, slug, attempt.id, params);
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ status: 'PENDING', can_retry: false });
    expect(JSON.stringify(down.body)).not.toContain(SECRET);
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(sale.id)).payments).toEqual([]);
    expect((await returnTo(shop, slug, attempt.id, params)).body.status).toBe(
      'PAID',
    );
  });

  it(`${t(8)} secrets never reach a log line, an error, a response, a stored gateway answer, the webhook log or the audit, whatever fails`, async () => {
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
    await turnOn(shop, slug);
    bodies.push(
      JSON.stringify(
        await gateways.saveCredentials(
          shop.id,
          slug,
          { fields: { password: 'wrong-pass-WRONGPW' } },
          shop.actor,
        ),
      ),
      JSON.stringify(await gateways.test(shop.id, slug, shop.actor)),
    );
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: FIELDS() },
      shop.actor,
    );
    await gateways.test(shop.id, slug, shop.actor);
    await gateways.update(shop.id, slug, { enabled: true }, shop.actor);
    const a = await placeOnline(shop, slug);
    const params = await customer(a.attempt.id);
    mock.state.failNext = 4;
    bodies.push(
      JSON.stringify((await returnTo(shop, slug, a.attempt.id, params)).body),
    );
    await gatewaySide(a.attempt.id, 'success', { report_amount: '1.00' });
    bodies.push(
      JSON.stringify((await returnTo(shop, slug, a.attempt.id, params)).body),
    );
    const { token } = await webhookOf(shop, slug);
    await notice(token, {
      invoice_number: a.attempt.id,
      trx_status: 'Success',
      password: SECRET,
      secret_key: SECRET,
    });
    bodies.push(JSON.stringify(await gateways.overview(shop.id)));
    for (const attempt of await db.paymentAttempt.findMany({})) {
      bodies.push(JSON.stringify(attempt));
    }
    for (const log of await db.paymentWebhookLog.findMany({})) {
      bodies.push(
        JSON.stringify(log, (_k, v: unknown) =>
          typeof v === 'bigint' ? String(v) : v,
        ),
      );
    }
    for (const audit of await db.storeAuditLog.findMany({})) {
      bodies.push(JSON.stringify({ ...audit, id: String(audit.id) }));
    }
    bodies.push(JSON.stringify(await db.storePaymentGateway.findMany({})));
    const everything = [...captured, ...bodies].join('\n');
    for (const value of [SECRET, 'wrong-pass-WRONGPW']) {
      expect(everything).not.toContain(value);
    }
  });

  it(`${t(9)} {PaymentPipelineService.availableGateways} (failure) the plan decides: no gateway feature cannot turn it On, and a shop that loses the feature stops offering it at checkout`, async () => {
    const none = await payShop({ gatewayFeature: false });
    await gateways.saveCredentials(
      none.id,
      slug,
      { fields: FIELDS() },
      none.actor,
    );
    await gateways.test(none.id, slug, none.actor);
    await expect(
      gateways.update(none.id, slug, { enabled: true }, none.actor),
    ).rejects.toThrow();

    const shop = await payShop();
    await turnOn(shop, slug);
    const config1 = await request(app.getHttpServer())
      .get('/api/v1/public/store/config')
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Forwarded-For', address());
    expect(
      config1.body.payment_methods.find(
        (m: { method: string; gateway?: string }) =>
          m.method === 'ONLINE' && m.gateway === slug,
      ),
    ).toMatchObject({ label: 'PayStation', test_mode: true });
    const plan = await db.plan.create({
      data: {
        name: 'No gateways paystation',
        price: 10,
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    await consumers.update(shop.id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    expect(await pipeline.availableGateways(shop.id)).toEqual([]);
    const refused = await place(
      shop,
      orderBody(shop, { payment_method: 'ONLINE', payment_gateway: slug }),
    );
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  // ---------------------------------------------------------------- what is particular to PayStation

  it("[BE-SPAY-520] {PaymentPipelineService.settle} (failure) PayStation's cancel return reads cancelled but is provisional: the status API still reads unpaid, the attempt stays open, and a later payment is recorded by the return or the reconcile job", async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const cancel = async () => {
      const order = await placeOnline(shop, slug);
      const link = await customer(order.attempt.id, 'cancel');
      expect(link).toMatchObject({
        status: 'Canceled',
        invoice_number: order.attempt.id,
      });
      const back = await returnTo(shop, slug, order.attempt.id, link);
      expect(back.body).toMatchObject({
        status: 'CANCELLED',
        message: 'You cancelled the payment.',
        can_retry: true,
      });
      expect((await attemptOf(order.attempt.id)).status).toBe('REDIRECTED');
      expect((await saleOf(order.sale.id)).payments).toEqual([]);
      return order;
    };
    const returned = await cancel();
    expect(
      (
        await returnTo(
          shop,
          slug,
          returned.attempt.id,
          await customer(returned.attempt.id),
        )
      ).body.status,
    ).toBe('PAID');
    const closed = await cancel();
    await gatewaySide(closed.attempt.id);
    await pipeline.reconcile(
      new Date(closed.attempt.created_at.getTime() + 80 * 60_000),
    );
    for (const order of [returned, closed]) {
      expect(await attemptOf(order.attempt.id)).toMatchObject({
        status: 'PAID',
        failure_reason: null,
      });
      expect((await saleOf(order.sale.id)).payments).toHaveLength(1);
    }
  });

  it('[BE-SPAY-521] {PaymentPipelineService.settle} (failure) a "paid" return the gateway answers with failed stays open, reads checking and holds pay again', async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { sale, attempt, phone } = await placeOnline(shop, slug);
    await gatewaySide(attempt.id, 'fail');
    const back = await returnTo(shop, slug, attempt.id, {
      status: 'success',
      invoice_number: attempt.id,
    });
    expect(back.body).toMatchObject({
      status: 'PENDING',
      can_retry: false,
      pay_again_blocked: true,
    });
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: 'REDIRECTED',
      return_claimed_paid_at: expect.any(Date),
    });
    const again = await publicPost(shop, '/payments/start', {
      order: sale.sale_number,
      phone,
      gateway: slug,
    });
    expect(again.status).toBe(409);
  });

  it("[BE-SPAY-522] {PaymentPipelineService.handleIpn} (failure) a notice for another shop's invoice or with a token of another gateway settles nothing", async () => {
    const shop = await payShop();
    const other = await payShop();
    await turnOn(shop, slug);
    await turnOn(other, slug);
    const theirs = await placeOnline(other, slug);
    await gatewaySide(theirs.attempt.id);
    const mine = await webhookOf(shop, slug);
    const crossed = await notice(mine.token, {
      invoice_number: theirs.attempt.id,
      trx_status: 'Success',
      trx_amount: 1080,
    });
    expect(crossed.status).toBe(200);
    expect((await attemptOf(theirs.attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(theirs.sale.id)).payments).toEqual([]);
    const wrongGateway = await request(app.getHttpServer())
      .post(`/api/v1/public/pay/aamarpay/${mine.token}/ipn`)
      .send({});
    expect(wrongGateway.status).toBe(404);
    // a notice that claims success for a payment nobody made pays nothing either
    const mineOrder = await placeOnline(shop, slug);
    await notice(mine.token, {
      invoice_number: mineOrder.attempt.id,
      trx_status: 'Success',
      trx_id: 'FORGED',
      trx_amount: 1080,
    });
    expect((await attemptOf(mineOrder.attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(mineOrder.sale.id)).payments).toEqual([]);
  });

  it('[BE-SPAY-523] {PaymentRefundService.refundOrder} (happy-path) PayStation documents no refund call: Returns offers none and says where to refund', async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const placed = await placeOnline(shop, slug);
    await returnTo(
      shop,
      slug,
      placed.attempt.id,
      await customer(placed.attempt.id),
    );
    for (const status of ['CONFIRMED', 'OUT_FOR_DELIVERY']) {
      await sales.updateOnlineOrderStatus(
        placed.sale.id,
        { status } as never,
        shop.id,
        shop.actor.userId,
      );
    }
    const refundService = context.moduleRef.get(
      (await import('../../src/store/payments/payment-refund.service'))
        .PaymentRefundService,
      { strict: false },
    );
    expect(
      await refundService.refundableFor(shop.id, placed.sale.id),
    ).toMatchObject({
      can_refund: false,
      label: 'PayStation',
    });
  });

  it('[BE-SPAY-524] {ConfigService.gatewayBaseUrl} (happy-path) PayStation has its sandbox and live address, which an environment value can point at the mock', () => {
    delete process.env.PAYSTATION_LIVE_URL;
    expect(config.gatewayBaseUrl('paystation', 'LIVE')).toBe(
      'https://api.paystation.com.bd',
    );
    expect(config.gatewayBaseUrl('paystation', 'SANDBOX')).toBe(mock.origin);
  });

  it('[BE-SPAY-525] {PaymentPipelineService.settle} (failure) an answer that names another invoice than ours is an order mismatch, never a payment', async () => {
    const shop = await payShop();
    await turnOn(shop, slug);
    const { sale, attempt } = await placeOnline(shop, slug);
    const params = await customer(attempt.id);
    await gatewaySide(attempt.id, 'success', {
      report_invoice: 'pa_000000000000000000000999',
    });
    const result = await returnTo(shop, slug, attempt.id, params);
    expect(result.body.status).toBe('FAILED');
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'ORDER_MISMATCH',
    });
    expect((await saleOf(sale.id)).payments).toEqual([]);
  });
});
