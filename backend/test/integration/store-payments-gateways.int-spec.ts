import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { ConfigService } from '../../src/config/config.service';
import { ADAPTERS } from '../../src/store/payments/adapters';
import { GatewaySlug } from '../../src/store/payments/gateway-adapter';
import { PaymentGatewaysService } from '../../src/store/payments/payment-gateways.service';
import { PaymentPipelineService } from '../../src/store/payments/payment-pipeline.service';
import { signStoreHost } from '../../src/store/store-host';
import { StoreService } from '../../src/store/store.service';
import { purchaseEventId } from '../../src/store/tracking/purchase-event';
import { startAamarpayMock } from '../payment-mocks/aamarpay-mock';
import { startEpsMock } from '../payment-mocks/eps-mock';
import { startPortwalletMock } from '../payment-mocks/portwallet-mock';
import { startShurjopayMock } from '../payment-mocks/shurjopay-mock';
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

type Slug = 'aamarpay' | 'shurjopay' | 'portwallet' | 'eps';
const SECRETS = {
  aamarpay: 'aamar-signature-SECRET-4411',
  shurjopay: 'shurjo-password-SECRET-5522',
  portwallet: 'port-secret-key-SECRET-6633',
  eps: 'eps-password-SECRET-7744',
};
const EPS_HASH_KEY = 'eps-hash-key-SECRET-8855=';
/** Test numbers: aamarPay 300s, ShurjoPay 320s, PortWallet 340s, EPS 360s (each gateway repeats the same scenarios) */
const BASE: Record<Slug, number> = {
  aamarpay: 300,
  shurjopay: 320,
  portwallet: 340,
  eps: 360,
};

describe('online store payments II: aamarPay, ShurjoPay, PortWallet, EPS (real Postgres, gateway mocks)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let aamar: Awaited<ReturnType<typeof startAamarpayMock>>;
  let shurjo: Awaited<ReturnType<typeof startShurjopayMock>>;
  let port: Awaited<ReturnType<typeof startPortwalletMock>>;
  let eps: Awaited<ReturnType<typeof startEpsMock>>;
  let gateways: PaymentGatewaysService;
  let pipeline: PaymentPipelineService;
  let consumers: ConsumerService;
  let sales: SalesService;
  let returns: ReturnService;
  let config: ConfigService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    aamar = await startAamarpayMock({
      signature_key: SECRETS.aamarpay,
      ipn: 'off',
    });
    shurjo = await startShurjopayMock({ password: SECRETS.shurjopay });
    port = await startPortwalletMock({
      secret_key: SECRETS.portwallet,
      ipn: 'off',
    });
    eps = await startEpsMock({
      password: SECRETS.eps,
      hash_key: EPS_HASH_KEY,
    });
    process.env.EPS_SANDBOX_URL = eps.origin;
    process.env.AAMARPAY_SANDBOX_URL = aamar.origin;
    process.env.SHURJOPAY_SANDBOX_URL = shurjo.origin;
    process.env.PORTWALLET_SANDBOX_URL = port.origin;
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
    returns = get(ReturnService);
    config = get(ConfigService);
    secret = config.storeInternalSecret;
  });
  // A failed beforeAll leaves some of these unset; every one still has to be closed or Jest never exits (open mock servers)
  afterAll(async () => {
    try {
      await context?.app.close();
    } finally {
      await aamar?.close();
      await shurjo?.close();
      await port?.close();
      await eps?.close();
      delete process.env.EPS_SANDBOX_URL;
      delete process.env.AAMARPAY_SANDBOX_URL;
      delete process.env.SHURJOPAY_SANDBOX_URL;
      delete process.env.PORTWALLET_SANDBOX_URL;
      delete process.env.PUBLIC_API_URL;
      await disconnect();
    }
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
    aamar.state.ipn = 'off';
    aamar.state.failNext = 0;
    aamar.payments.clear();
    aamar.byTran.clear();
    aamar.ipnTargets.clear();
    shurjo.state.failNext = 0;
    shurjo.state.tokenCalls = 0;
    shurjo.state.expireOnNextCall = false;
    shurjo.orders.clear();
    shurjo.byCustomer.clear();
    shurjo.tokens.clear();
    port.state.ipn = 'off';
    port.state.failNext = 0;
    port.invoices.clear();
    port.byReference.clear();
    port.clock.offset = 0;
    eps.state.failNext = 0;
    eps.state.tokenCalls = 0;
    eps.state.expireOnNextCall = false;
    eps.txns.clear();
    eps.byMerchant.clear();
    eps.tokens.clear();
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

  const FIELDS: Record<Slug, () => Record<string, string>> = {
    aamarpay: () => ({
      store_id: aamar.creds.store_id,
      signature_key: SECRETS.aamarpay,
    }),
    shurjopay: () => ({
      username: shurjo.creds.username,
      password: SECRETS.shurjopay,
      prefix: shurjo.creds.prefix,
    }),
    portwallet: () => ({
      app_key: port.creds.app_key,
      secret_key: SECRETS.portwallet,
    }),
    eps: () => ({
      merchant_id: eps.creds.merchant_id,
      store_id: eps.creds.store_id,
      username: eps.creds.username,
      password: SECRETS.eps,
      hash_key: EPS_HASH_KEY,
    }),
  };

  /** Credentials saved, tested and turned on */
  async function turnOn(shop: Shop, slug: Slug) {
    await gateways.saveCredentials(
      shop.id,
      slug,
      { fields: FIELDS[slug]() },
      shop.actor,
    );
    expect(await gateways.test(shop.id, slug, shop.actor)).toMatchObject({
      ok: true,
    });
    await gateways.update(shop.id, slug, { enabled: true }, shop.actor);
  }
  const webhookOf = async (shop: Shop, slug: Slug) => {
    const row = await db.storePaymentGateway.findFirstOrThrow({
      where: {
        consumer_id: shop.id,
        gateway:
          ADAPTERS[
            slug.toUpperCase() as
              | 'AAMARPAY'
              | 'SHURJOPAY'
              | 'PORTWALLET'
              | 'EPS'
          ].prismaId,
      },
    });
    return {
      token: row.webhook_token,
      url: `${process.env.PUBLIC_API_URL}/api/v1/public/pay/${slug}/${row.webhook_token}/ipn`,
    };
  };
  /** aamarPay's IPN address is registered with its support: the mock is told where to post it */
  const registerAamarIpn = async (shop: Shop) => {
    aamar.ipnTargets.set('default', (await webhookOf(shop, 'aamarpay')).url);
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
  async function placeOnline(shop: Shop, slug: Slug) {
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
  type Outcome = 'success' | 'fail' | 'cancel';

  const formFields = (html: string) =>
    Object.fromEntries(
      [...html.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [
        m[1],
        m[2],
      ]),
    ) as Record<string, string>;
  const viaLocation = (response: Response) =>
    Object.fromEntries(
      new URL(response.headers.get('location')!).searchParams,
    ) as Record<string, string>;
  const pressButton = (path: string, outcome: Outcome) =>
    fetch(path, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ outcome }).toString(),
    });

  /** What the customer does on the gateway's page, and what their browser carries back to the shop */
  async function customer(
    slug: Slug,
    attemptId: string,
    outcome: Outcome = 'success',
  ): Promise<Record<string, string>> {
    if (slug === 'aamarpay') {
      const p = aamar.byTran.get(attemptId)!;
      const page = await pressButton(
        `${aamar.origin}/paynow/${p.track}/done`,
        outcome,
      );
      // aamarPay posts a form back, except for Cancel: a bare link to the cancel address
      return page.status === 302
        ? viaLocation(page)
        : formFields(await page.text());
    }
    if (slug === 'shurjopay') {
      const o = shurjo.byCustomer.get(attemptId)!;
      return viaLocation(
        await pressButton(
          `${shurjo.origin}/checkout/${o.sp_order_id}/done`,
          outcome,
        ),
      );
    }
    if (slug === 'eps') {
      const t = eps.byMerchant.get(attemptId)!;
      return viaLocation(
        await pressButton(`${eps.origin}/PG/${t.id}/done`, outcome),
      );
    }
    const inv = port.byReference.get(attemptId)!;
    return viaLocation(
      await pressButton(`${port.origin}/pay/${inv.invoice_id}/done`, outcome),
    );
  }
  /** The customer pays (or not) on the gateway side and never comes back: a closed browser */
  const gatewaySide = (
    slug: Slug,
    attemptId: string,
    outcome: Outcome = 'success',
    extra: Record<string, string> = {},
  ) => {
    const origin = {
      aamarpay: aamar,
      shurjopay: shurjo,
      portwallet: port,
      eps,
    }[slug].origin;
    return fetch(`${origin}/__mock/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        tran_id: attemptId,
        outcome,
        ...extra,
      }).toString(),
    });
  };
  const returnTo = (
    shop: Shop,
    gateway: GatewaySlug,
    attempt: string,
    params: Record<string, string>,
  ) => publicPost(shop, '/payments/return', { gateway, attempt, params });
  const post = (slug: string, token: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/public/pay/${slug}/${token}/ipn`)
      .type('form')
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

  // ---------------------------------------------------------------- the same scenarios for each gateway

  const SLUGS: Slug[] = ['aamarpay', 'shurjopay', 'portwallet', 'eps'];
  const prismaOf = (slug: Slug) =>
    slug.toUpperCase() as 'AAMARPAY' | 'SHURJOPAY' | 'PORTWALLET' | 'EPS';

  for (const slug of SLUGS) {
    const adapter = ADAPTERS[prismaOf(slug)];
    const t = (k: number) => `[BE-SPAY-${BASE[slug] + k}]`;
    const secretValue = SECRETS[slug];

    describe(adapter.label, () => {
      it(`${t(0)} {PaymentGatewaysService.saveCredentials} (happy-path) the required fields drive the form, keys are sealed and write-only, and the gateway turns On only after a passing test`, async () => {
        const shop = await payShop();
        const before = await gateways.overview(shop.id);
        const card = before.gateways.find((g) => g.gateway === slug)!;
        expect(card.label).toBe(adapter.label);
        expect(card.fields.map((f) => f.name)).toEqual(
          adapter.requiredFields.map((f) => f.name),
        );
        expect(card.webhook.setup).toBe(adapter.webhookSetup);
        // Not On without a test
        await gateways.saveCredentials(
          shop.id,
          slug,
          { fields: FIELDS[slug]() },
          shop.actor,
        );
        await expect(
          gateways.update(shop.id, slug, { enabled: true }, shop.actor),
        ).rejects.toThrow();
        const row = await db.storePaymentGateway.findFirstOrThrow({
          where: { consumer_id: shop.id, gateway: prismaOf(slug) },
        });
        expect(row.credentials_enc).toMatch(/^v1\./);
        expect(row.credentials_enc).not.toContain(secretValue);
        expect(JSON.stringify(row.credentials_hint)).not.toContain(secretValue);
        const overview = await gateways.overview(shop.id);
        expect(JSON.stringify(overview)).not.toContain(secretValue);
        const secretField = adapter.requiredFields.find(
          (f) => f.kind === 'secret',
        )!;
        expect(
          overview.gateways
            .find((g) => g.gateway === slug)!
            .fields.find((f) => f.name === secretField.name)!.hint,
        ).toBe(`••••${secretValue.slice(-4)}`);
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
        // Wrong secret: a plain refusal that never repeats the secret
        await gateways.saveCredentials(
          shop.id,
          slug,
          { fields: { [secretField.name]: 'wrong-secret-WRONGVALUE' } },
          shop.actor,
        );
        const bad = await gateways.test(shop.id, slug, shop.actor);
        expect(bad).toMatchObject({ ok: false });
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
          gateway: prismaOf(slug),
          mode: 'SANDBOX',
          status: 'REDIRECTED',
        });
        expect(attempt.gateway_ref).toBeTruthy();
        expect(Number(attempt.amount)).toBe(1080);
        const params = await customer(slug, attempt.id);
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
        expect(
          (await returnTo(shop, slug, attempt.id, params)).body.status,
        ).toBe('PAID');
        const paid = await saleOf(sale.id);
        expect(paid.payment_status).toBe('paid');
        expect(Number(paid.received_amount)).toBe(1080);
        expect(paid.payments).toHaveLength(1);
        expect(paid.payments[0]).toMatchObject({
          payment_method: 'ONLINE_GATEWAY',
        });
        expect(paid.payments[0].reference).toMatch(
          new RegExp(`^${adapter.label} \\S+`),
        );
        const done = await attemptOf(attempt.id);
        expect(done).toMatchObject({ status: 'PAID', failure_reason: null });
        expect(done.verified_at).not.toBeNull();
        expect(JSON.stringify(done.raw_last)).not.toContain(secretValue);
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
          await customer(slug, failed.attempt.id, 'fail'),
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
          await customer(slug, cancelled.attempt.id, 'cancel'),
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
        expect(
          (
            await returnTo(
              shop,
              slug,
              second.id,
              await customer(slug, second.id),
            )
          ).body.status,
        ).toBe('PAID');
        expect((await saleOf(failed.sale.id)).payment_status).toBe('paid');
      });

      it(`${t(3)} {PaymentPipelineService.handleReturn} (failure) a forged "paid" return for a payment nobody made pays nothing`, async () => {
        const shop = await payShop();
        await turnOn(shop, slug);
        const forged = await placeOnline(shop, slug);
        const claim = await returnTo(shop, slug, forged.attempt.id, {
          status: 'ACCEPTED',
          pay_status: 'Successful',
          mer_txnid: forged.attempt.id,
          invoice_id: forged.attempt.gateway_ref ?? 'made-up',
          order_id: 'made-up',
          amount: '1080.00',
        });
        expect(claim.body.status).not.toBe('PAID');
        expect((await saleOf(forged.sale.id)).payments).toEqual([]);
        expect((await saleOf(forged.sale.id)).payment_status).toBe('due');
        // A return that names another attempt's transaction is not even used as a hint
        const other = await placeOnline(shop, slug);
        await gatewaySide(slug, other.attempt.id);
        const swapped = await returnTo(shop, slug, forged.attempt.id, {
          mer_txnid: other.attempt.id,
          pay_status: 'Successful',
        });
        expect(swapped.body.status).not.toBe('PAID');
        expect((await saleOf(forged.sale.id)).payments).toEqual([]);
      });

      it(`${t(4)} {PaymentPipelineService.settle} (happy-path) ${slug === 'shurjopay' || slug === 'eps' ? 'the return and the reconcile job together' : 'the IPN arriving before the browser, and the IPN and the return at the same moment'} make one payment`, async () => {
        const shop = await payShop();
        await turnOn(shop, slug);
        if (slug === 'shurjopay' || slug === 'eps') {
          // ShurjoPay has no IPN, and EPS's is not used: the customer's return races the reconcile job
          const order = await placeOnline(shop, slug);
          const params = await customer(slug, order.attempt.id);
          const start = order.attempt.created_at.getTime();
          const results = await Promise.all([
            returnTo(shop, slug, order.attempt.id, params),
            pipeline.reconcile(new Date(start + 11 * 60_000)),
            returnTo(shop, slug, order.attempt.id, params),
          ]);
          expect(results[0].body.status).toBe('PAID');
          expect((await saleOf(order.sale.id)).payments).toHaveLength(1);
          // ShurjoPay's IPN address is the shop's to hand over; EPS has none
          const card = (await gateways.overview(shop.id)).gateways.find(
            (g) => g.gateway === slug,
          )!;
          expect(card.webhook).toEqual(
            slug === 'shurjopay'
              ? { setup: 'ask-support', url: (await webhookOf(shop, slug)).url }
              : { setup: 'none', url: null },
          );
          return;
        }
        if (slug === 'aamarpay') {
          await registerAamarIpn(shop);
          aamar.state.ipn = 'before-return';
        } else {
          port.state.ipn = 'before-return';
        }
        const first = await placeOnline(shop, slug);
        const params = await customer(slug, first.attempt.id);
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
        // PortWallet's IPN names only its invoice; the shop's own attempt is found through it
        expect(logs[0]).toMatchObject({
          gateway: prismaOf(slug),
          attempt_id: first.attempt.id,
          verified: true,
        });
        expect(JSON.stringify(logs[0].body)).not.toContain(secretValue);

        // Return and IPN at the same moment
        aamar.state.ipn = 'off';
        port.state.ipn = 'off';
        const second = await placeOnline(shop, slug);
        const params2 = await customer(slug, second.attempt.id);
        const { token } = await webhookOf(shop, slug);
        const ipnBody =
          slug === 'aamarpay'
            ? {
                mer_txnid: second.attempt.id,
                pay_status: 'Successful',
                pg_txnid: 'x',
              }
            : {
                invoice_id: second.attempt.gateway_ref,
                status: 'ACCEPTED',
              };
        const results = await Promise.all([
          returnTo(shop, slug, second.attempt.id, params2),
          post(slug, token, ipnBody),
          returnTo(shop, slug, second.attempt.id, params2),
          post(slug, token, ipnBody),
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
        await gatewaySide(slug, paid.attempt.id); // paid, browser closed, nothing posted to us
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
        const params = await customer(slug, attempt.id);
        await gatewaySide(slug, attempt.id, 'success', {
          report_amount: '10.00',
        });
        const result = await returnTo(shop, slug, attempt.id, params);
        expect(result.body).toMatchObject({
          status: 'FAILED',
          message:
            'The payment could not be confirmed. Please contact the shop.',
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
        const params = await customer(slug, attempt.id);
        const mock = {
          aamarpay: aamar,
          shurjopay: shurjo,
          portwallet: port,
          eps,
        }[slug];
        mock.state.failNext = 1;
        const down = await returnTo(shop, slug, attempt.id, params);
        expect(down.status).toBe(200);
        expect(down.body).toMatchObject({
          status: 'PENDING',
          can_retry: false,
        });
        expect(JSON.stringify(down.body)).not.toContain(secretValue);
        expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
        expect((await saleOf(sale.id)).payments).toEqual([]);
        expect(
          (await returnTo(shop, slug, attempt.id, params)).body.status,
        ).toBe('PAID');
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
        for (const level of [
          'log',
          'warn',
          'error',
          'debug',
          'verbose',
        ] as const) {
          jest.spyOn(Logger.prototype, level).mockImplementation(record);
        }
        jest.spyOn(console, 'error').mockImplementation(record);
        jest.spyOn(console, 'warn').mockImplementation(record);
        jest.spyOn(console, 'log').mockImplementation(record);
        const bodies: string[] = [];
        const shop = await payShop();
        await turnOn(shop, slug);
        const secretField = adapter.requiredFields.find(
          (f) => f.kind === 'secret',
        )!;
        const mock = {
          aamarpay: aamar,
          shurjopay: shurjo,
          portwallet: port,
          eps,
        }[slug];
        // a wrong key, a gateway that is down, a forged return, a mismatch
        bodies.push(
          JSON.stringify(
            await gateways.saveCredentials(
              shop.id,
              slug,
              { fields: { [secretField.name]: 'wrong-pass-WRONGPW' } },
              shop.actor,
            ),
          ),
          JSON.stringify(await gateways.test(shop.id, slug, shop.actor)),
        );
        await gateways.saveCredentials(
          shop.id,
          slug,
          { fields: FIELDS[slug]() },
          shop.actor,
        );
        await gateways.test(shop.id, slug, shop.actor);
        await gateways.update(shop.id, slug, { enabled: true }, shop.actor);
        const a = await placeOnline(shop, slug);
        const params = await customer(slug, a.attempt.id);
        mock.state.failNext = 4;
        bodies.push(
          JSON.stringify(
            (await returnTo(shop, slug, a.attempt.id, params)).body,
          ),
        );
        await gatewaySide(slug, a.attempt.id, 'success', {
          report_amount: '1.00',
        });
        bodies.push(
          JSON.stringify(
            (await returnTo(shop, slug, a.attempt.id, params)).body,
          ),
        );
        const { token } = await webhookOf(shop, slug);
        await post(slug, token, {
          mer_txnid: a.attempt.id,
          invoice_id: a.attempt.gateway_ref,
          signature_key: secretValue,
          secret_key: secretValue,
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
        for (const value of [
          secretValue,
          'wrong-pass-WRONGPW',
          ...(slug === 'eps' ? [EPS_HASH_KEY] : []),
        ]) {
          expect(everything).not.toContain(value);
        }
      });

      it(`${t(9)} {PaymentPipelineService.availableGateways} (failure) the plan decides: no gateway feature cannot turn it On, a plan over its limit offers only the first gateways, and a shop that loses the feature stops offering it at checkout`, async () => {
        const none = await payShop({ gatewayFeature: false });
        await gateways.saveCredentials(
          none.id,
          slug,
          { fields: FIELDS[slug]() },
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
        ).toMatchObject({ label: adapter.label, test_mode: true });
        const plan = await db.plan.create({
          data: {
            name: `No gateways ${slug}`,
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
    });
  }

  // ---------------------------------------------------------------- what is particular to one gateway

  it('[BE-SPAY-380] aamarpayAdapter.verify (happy-path) the amount the shop asked for is compared, so a gateway charge on top of it is not a mismatch, and the browser POST body (unsigned) cannot name another transaction', async () => {
    const shop = await payShop();
    await turnOn(shop, 'aamarpay');
    const { sale, attempt } = await placeOnline(shop, 'aamarpay');
    const params = await customer('aamarpay', attempt.id);
    // The buyer carries a 2% charge: `amount` is higher, `amount_original` is ours
    aamar.byTran.get(attempt.id)!.amount = '1101.60';
    aamar.byTran.get(attempt.id)!.report_amount = '1080.00';
    expect(
      (await returnTo(shop, 'aamarpay', attempt.id, params)).body.status,
    ).toBe('PAID');
    expect(Number((await saleOf(sale.id)).received_amount)).toBe(1080);
  });

  it("[BE-SPAY-381] {GatewayTokenService.sourceFor} (happy-path) ShurjoPay: one token serves start, return and reconcile; an ended token is replaced once; the cap is not bKash's two an hour", async () => {
    const shop = await payShop();
    await turnOn(shop, 'shurjopay');
    shurjo.state.tokenCalls = 0;
    const first = await placeOnline(shop, 'shurjopay');
    const second = await placeOnline(shop, 'shurjopay');
    await returnTo(
      shop,
      'shurjopay',
      first.attempt.id,
      await customer('shurjopay', first.attempt.id),
    );
    await pipeline.reconcile(
      new Date(second.attempt.created_at.getTime() + 11 * 60_000),
    );
    // The test call before turning On made the one token; every later call used it
    expect(shurjo.state.tokenCalls).toBe(0);
    const tokenRow = await db.gatewayToken.findFirstOrThrow({
      where: { consumer_id: shop.id, gateway: 'SHURJOPAY' },
    });
    expect(tokenRow.token_enc).toMatch(/^v1\./);
    expect(tokenRow.token_enc).not.toContain(shurjo.creds.password);
    expect(tokenRow.calls_in_hour).toBe(1);
    // ShurjoPay ends the token early: one new token, the payment still goes through
    shurjo.state.expireOnNextCall = true;
    const third = await placeOnline(shop, 'shurjopay');
    expect(shurjo.state.tokenCalls).toBe(1);
    expect(
      (
        await returnTo(
          shop,
          'shurjopay',
          third.attempt.id,
          await customer('shurjopay', third.attempt.id),
        )
      ).body.status,
    ).toBe('PAID');
    // Three or more calls in an hour are fine (bKash's cap of two does not apply)
    await db.gatewayToken.updateMany({
      where: { consumer_id: shop.id, gateway: 'SHURJOPAY' },
      data: { token_enc: null, expires_at: null },
    });
    for (let i = 0; i < 3; i++) {
      await db.gatewayToken.updateMany({
        where: { consumer_id: shop.id, gateway: 'SHURJOPAY' },
        data: { token_enc: null, expires_at: null },
      });
      expect((await gateways.test(shop.id, 'shurjopay', shop.actor)).ok).toBe(
        true,
      );
    }
  });

  it("[BE-SPAY-382] shurjopayAdapter.verify (failure) the order id in the browser address is never used: a return carrying another order's id verifies our own stored one", async () => {
    const shop = await payShop();
    await turnOn(shop, 'shurjopay');
    const mine = await placeOnline(shop, 'shurjopay');
    const theirs = await placeOnline(shop, 'shurjopay');
    await gatewaySide('shurjopay', theirs.attempt.id); // the other order is paid, mine is not
    const result = await returnTo(shop, 'shurjopay', mine.attempt.id, {
      order_id: theirs.attempt.gateway_ref!,
    });
    expect(result.body.status).not.toBe('PAID');
    expect((await saleOf(mine.sale.id)).payments).toEqual([]);
  });

  it('[BE-SPAY-383] portwalletAdapter.verify (failure) a server clock that is off is reported in plain words and leaves the attempt open; once the clock is right the payment is recovered', async () => {
    const shop = await payShop();
    await turnOn(shop, 'portwallet');
    const { attempt, sale } = await placeOnline(shop, 'portwallet');
    const params = await customer('portwallet', attempt.id);
    port.clock.offset = 3_600_000;
    const off = await returnTo(shop, 'portwallet', attempt.id, params);
    expect(off.body).toMatchObject({ status: 'PENDING' });
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(sale.id)).payments).toEqual([]);
    port.clock.offset = 0;
    expect(
      (await returnTo(shop, 'portwallet', attempt.id, params)).body.status,
    ).toBe('PAID');
  });

  it('[BE-SPAY-384] {PaymentRefundService.refundOrder} (happy-path) PortWallet refunds go through Returns and show pending; aamarPay and ShurjoPay offer no refund and say where to do it', async () => {
    const shop = await payShop();
    await turnOn(shop, 'portwallet');
    await turnOn(shop, 'aamarpay');
    const paidAndOut = async (slug: Slug) => {
      const placed = await placeOnline(shop, slug);
      await returnTo(
        shop,
        slug,
        placed.attempt.id,
        await customer(slug, placed.attempt.id),
      );
      for (const status of ['CONFIRMED', 'OUT_FOR_DELIVERY']) {
        await sales.updateOnlineOrderStatus(
          placed.sale.id,
          { status } as never,
          shop.id,
          shop.actor.userId,
        );
      }
      const item = await db.saleItem.findFirstOrThrow({
        where: { sale_id: placed.sale.id },
      });
      return { ...placed, item };
    };
    const makeReturn = (
      order: Awaited<ReturnType<typeof paidAndOut>>,
      amount: number,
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
        payments: [{ payment_method: 'ONLINE_GATEWAY', amount }],
      } as never);
    const pw = await paidAndOut('portwallet');
    const made = (await makeReturn(pw, 500)) as {
      gateway_refunds: Array<{ status: string }>;
    };
    expect(made.gateway_refunds).toEqual([
      expect.objectContaining({ status: 'PENDING' }),
    ]);
    expect((await attemptOf(pw.attempt.id)).status).toBe('PARTIAL_REFUNDED');
    const refundService = context.moduleRef.get(
      (await import('../../src/store/payments/payment-refund.service'))
        .PaymentRefundService,
      { strict: false },
    );
    // PortWallet cannot be asked about a refund, so its pending ones never take a place in the job's batch
    expect(
      await refundService.reconcilePending(new Date(Date.now() + 10 * 60_000)),
    ).toEqual({ checked: 0, done: 0, failed: 0 });
    expect(
      [...port.invoices.values()].find((i) => i.reference === pw.attempt.id)!
        .refunds,
    ).toEqual([expect.objectContaining({ amount: '500.00' })]);
    const am = await paidAndOut('aamarpay');
    await expect(makeReturn(am, 500)).rejects.toThrow(/can refund it/);
    const orders = context.moduleRef.get(
      (await import('../../src/store/payments/payment-refund.service'))
        .PaymentRefundService,
      { strict: false },
    );
    expect(await orders.refundableFor(shop.id, am.sale.id)).toMatchObject({
      can_refund: false,
      label: 'aamarPay',
    });
    expect(await orders.refundableFor(shop.id, pw.sale.id)).toMatchObject({
      can_refund: true,
      label: 'PortWallet',
    });
  });

  it("[BE-SPAY-385] {PaymentGatewaysService.ensureRow} (happy-path) {PaymentGatewaysService.overview} the first visit makes one Off row per gateway (seven), the IPN address is shown only where one is set up on the gateway's side", async () => {
    const shop = await payShop();
    const overview = await gateways.overview(shop.id);
    expect(overview.gateways.map((g) => g.gateway)).toEqual([
      'sslcommerz',
      'bkash',
      'aamarpay',
      'shurjopay',
      'portwallet',
      'eps',
      'paystation',
    ]);
    const aamarToken = (await webhookOf(shop, 'aamarpay')).token;
    const byName = Object.fromEntries(
      overview.gateways.map((g) => [g.gateway, g.webhook]),
    );
    expect(byName.aamarpay).toEqual({
      setup: 'ask-support',
      url: `${process.env.PUBLIC_API_URL}/api/v1/public/pay/aamarpay/${aamarToken}/ipn`,
    });
    expect(byName.shurjopay).toEqual({
      setup: 'ask-support',
      url: (await webhookOf(shop, 'shurjopay')).url,
    });
    expect(byName.eps).toEqual({ setup: 'none', url: null });
    const psToken = (
      await db.storePaymentGateway.findFirstOrThrow({
        where: { consumer_id: shop.id, gateway: 'PAYSTATION' },
      })
    ).webhook_token;
    expect(byName.paystation).toEqual({
      setup: 'ask-support',
      url: `${process.env.PUBLIC_API_URL}/api/v1/public/pay/paystation/${psToken}/ipn`,
    });
    expect(byName.portwallet).toEqual({ setup: 'per-request', url: null });
    expect(
      await db.storePaymentGateway.count({
        where: { consumer_id: shop.id, enabled: true },
      }),
    ).toBe(0);
  });

  it('[BE-SPAY-386] {ConfigService.gatewayBaseUrl} (happy-path) each new gateway has its sandbox and live address, which an environment value can point at a mock', () => {
    delete process.env.AAMARPAY_LIVE_URL;
    expect(config.gatewayBaseUrl('aamarpay', 'LIVE')).toBe(
      'https://secure.aamarpay.com',
    );
    expect(config.gatewayBaseUrl('shurjopay', 'LIVE')).toBe(
      'https://engine.shurjopayment.com/api',
    );
    expect(config.gatewayBaseUrl('portwallet', 'LIVE')).toBe(
      'https://api.portpos.com/payment/v2',
    );
    expect(config.gatewayBaseUrl('eps', 'LIVE')).toBe(
      'https://pgapi.eps.com.bd',
    );
    expect(config.gatewayBaseUrl('aamarpay', 'SANDBOX')).toBe(aamar.origin);
    expect(config.gatewayBaseUrl('eps', 'SANDBOX')).toBe(eps.origin);
    expect(config.gatewayBaseUrl('shurjopay', 'SANDBOX')).toBe(shurjo.origin);
    expect(config.gatewayBaseUrl('portwallet', 'SANDBOX')).toBe(port.origin);
  });

  it("[BE-SPAY-387] {PaymentPipelineService.handleIpn} (failure) a webhook token of one gateway does not work for another, and PortWallet's IPN for an invoice of another shop settles nothing there", async () => {
    const shop = await payShop();
    const other = await payShop();
    await turnOn(shop, 'portwallet');
    await turnOn(other, 'portwallet');
    await turnOn(shop, 'aamarpay');
    const theirs = await placeOnline(other, 'portwallet');
    await gatewaySide('portwallet', theirs.attempt.id);
    const mine = await webhookOf(shop, 'portwallet');
    expect(
      (await post('portwallet', (await webhookOf(shop, 'aamarpay')).token, {}))
        .status,
    ).toBe(404);
    const crossed = await post('portwallet', mine.token, {
      invoice_id: theirs.attempt.gateway_ref,
      status: 'ACCEPTED',
    });
    expect(crossed.status).toBe(200);
    expect((await attemptOf(theirs.attempt.id)).status).toBe('REDIRECTED');
    expect((await saleOf(theirs.sale.id)).payments).toEqual([]);
  });

  it('[BE-SPAY-388] {PaymentPipelineService.settle} (failure) aamarPay can still be paid on the same page after its Cancel link: the customer reads cancelled, the attempt stays open, and the later payment is recorded by the return or by the reconcile job', async () => {
    const shop = await payShop();
    await turnOn(shop, 'aamarpay');
    const cancel = async () => {
      const order = await placeOnline(shop, 'aamarpay');
      // The real cancel link is a bare GET that carries only the marker we put on the cancel address
      const link = await customer('aamarpay', order.attempt.id, 'cancel');
      expect(link).toEqual({ aamarpay_result: 'cancel' });
      const back = await returnTo(shop, 'aamarpay', order.attempt.id, link);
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
    const params = await customer('aamarpay', returned.attempt.id);
    expect(
      (await returnTo(shop, 'aamarpay', returned.attempt.id, params)).body
        .status,
    ).toBe('PAID');
    const closed = await cancel();
    await gatewaySide('aamarpay', closed.attempt.id);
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

  it('[BE-SPAY-390] {PaymentPipelineService.settle} (failure) EPS reads "Cancel" for a payment nobody has finished: it stays open until the customer comes back saying cancelled, and a late payment is still recorded', async () => {
    const shop = await payShop();
    await turnOn(shop, 'eps');
    const { sale, attempt } = await placeOnline(shop, 'eps');
    expect(eps.byMerchant.get(attempt.id)!.status).toBe('Initiated');
    const early = await returnTo(shop, 'eps', attempt.id, {});
    expect(early.body).toMatchObject({ status: 'PENDING', can_retry: false });
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    await pipeline.reconcile(
      new Date(attempt.created_at.getTime() + 11 * 60_000),
    );
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    await gatewaySide('eps', attempt.id);
    await pipeline.reconcile(
      new Date(attempt.created_at.getTime() + 80 * 60_000),
    );
    expect((await attemptOf(attempt.id)).status).toBe('PAID');
    expect((await saleOf(sale.id)).payments).toHaveLength(1);
  });

  it('[BE-SPAY-391] epsAdapter.testCredentials (failure) a wrong hash key and one token for the whole payment: signing is checked by EPS, errors arrive as 200 and read as plain words', async () => {
    const shop = await payShop();
    await gateways.saveCredentials(
      shop.id,
      'eps',
      { fields: { ...FIELDS.eps(), hash_key: 'a-wrong-hash-key-WRONGHASH' } },
      shop.actor,
    );
    const bad = await gateways.test(shop.id, 'eps', shop.actor);
    expect(bad).toEqual({
      ok: false,
      message: 'Wrong username, password or hash key.',
    });
    expect(JSON.stringify(bad)).not.toContain('WRONGHASH');
    await gateways.saveCredentials(
      shop.id,
      'eps',
      { fields: FIELDS.eps() },
      shop.actor,
    );
    expect(await gateways.test(shop.id, 'eps', shop.actor)).toMatchObject({
      ok: true,
    });
    await gateways.update(shop.id, 'eps', { enabled: true }, shop.actor);
    eps.state.tokenCalls = 0;
    const order = await placeOnline(shop, 'eps');
    await returnTo(
      shop,
      'eps',
      order.attempt.id,
      await customer('eps', order.attempt.id),
    );
    expect(eps.state.tokenCalls).toBe(0);
    eps.state.expireOnNextCall = true;
    const second = await placeOnline(shop, 'eps');
    expect(eps.state.tokenCalls).toBe(1);
    expect(
      (
        await returnTo(
          shop,
          'eps',
          second.attempt.id,
          await customer('eps', second.attempt.id),
        )
      ).body.status,
    ).toBe('PAID');
  });

  it('[BE-SPAY-392] {PaymentPipelineService.handleIpn} (failure) EPS encrypted IPN is not supported: it is logged and settles nothing, and the reconcile job still pays', async () => {
    const shop = await payShop();
    await turnOn(shop, 'eps');
    const { sale, attempt } = await placeOnline(shop, 'eps');
    await gatewaySide('eps', attempt.id);
    const { token } = await webhookOf(shop, 'eps');
    const res = await request(app.getHttpServer())
      .post(`/api/v1/public/pay/eps/${token}/ipn`)
      .send({ Data: 'aXY=:Y2lwaGVy' });
    expect(res.status).toBe(200);
    expect((await attemptOf(attempt.id)).status).toBe('REDIRECTED');
    await pipeline.reconcile(
      new Date(attempt.created_at.getTime() + 11 * 60_000),
    );
    expect((await saleOf(sale.id)).payments).toHaveLength(1);
  });

  it('[BE-SPAY-395] {PaymentPipelineService.settle} (failure) aamarPay, PortWallet and EPS: a "paid" return the gateway answers with failed or cancelled stays open, reads checking and holds pay again; ShurjoPay\'s return claims nothing', async () => {
    const shop = await payShop();
    for (const slug of ['aamarpay', 'portwallet', 'eps'] as const) {
      await turnOn(shop, slug);
      const { sale, attempt, phone } = await placeOnline(shop, slug);
      await gatewaySide(slug, attempt.id, 'fail');
      const claims: Record<string, Record<string, string>> = {
        aamarpay: { pay_status: 'Successful', mer_txnid: attempt.id },
        portwallet: {
          status: 'ACCEPTED',
          invoice_id: attempt.gateway_ref!,
          reference: attempt.id,
        },
        eps: { Status: 'Success', MerchantTransactionId: attempt.id },
      };
      const back = await returnTo(shop, slug, attempt.id, claims[slug]);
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
    }
    await turnOn(shop, 'shurjopay');
    const order = await placeOnline(shop, 'shurjopay');
    const back = await returnTo(
      shop,
      'shurjopay',
      order.attempt.id,
      await customer('shurjopay', order.attempt.id, 'fail'),
    );
    expect(back.body).toMatchObject({ status: 'FAILED', can_retry: true });
    expect(
      (await attemptOf(order.attempt.id)).return_claimed_paid_at,
    ).toBeNull();
  });

  it("[BE-SPAY-415] {PaymentPipelineService.handleIpn} (happy-path) ShurjoPay's notice, a POST with its order id in the address or the body, makes the server verify and record the payment", async () => {
    const shop = await payShop();
    await turnOn(shop, 'shurjopay');
    const { token } = await webhookOf(shop, 'shurjopay');
    const url = `/api/v1/public/pay/shurjopay/${token}/ipn`;
    for (const where of ['query', 'body'] as const) {
      const { sale, attempt } = await placeOnline(shop, 'shurjopay');
      // Not paid yet: the notice alone pays nothing
      await post('shurjopay', token, { order_id: attempt.gateway_ref });
      expect((await saleOf(sale.id)).payments).toEqual([]);
      await gatewaySide('shurjopay', attempt.id);
      const answer =
        where === 'query'
          ? await request(app.getHttpServer())
              .post(url)
              .query({ order_id: attempt.gateway_ref })
          : await request(app.getHttpServer())
              .post(url)
              .send({ order_id: attempt.gateway_ref });
      expect(answer.status).toBe(200);
      expect(await attemptOf(attempt.id)).toMatchObject({
        status: 'PAID',
        failure_reason: null,
      });
      expect((await saleOf(sale.id)).payments).toHaveLength(1);
    }
  });
});
