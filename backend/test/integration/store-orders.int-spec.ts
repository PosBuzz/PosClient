import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ConfigService } from '../../src/config/config.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { signStoreHost } from '../../src/store/store-host';
import { StoreOrdersService } from '../../src/store/store-orders.service';
import { StoreService } from '../../src/store/store.service';
import { TurnstileService } from '../../src/store/turnstile.service';
import {
  createBatch,
  createCategory,
  createCustomer,
  createPromotion,
  createTenant,
  createVariant,
  seedPermissionCatalog,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { findViolations } from '../helpers/invariants';

const COST = 41.37;
const REFUSED = 'We could not place this order. Please call the shop.';
const NOT_FOUND = 'We could not find that order. Check the number and phone.';

describe('online store web orders and tracking (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let store: StoreService;
  let consumers: ConsumerService;
  let sales: SalesService;
  let config: ConfigService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    store = get(StoreService);
    consumers = get(ConsumerService);
    sales = get(SalesService);
    config = get(ConfigService);
    secret = config.storeInternalSecret;
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
  });

  // ---------------------------------------------------------------- fixtures

  async function liveShop() {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    n += 1;
    const plan = await db.plan.create({
      data: {
        name: `Orders plan ${n}`,
        price: 10,
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    await consumers.update(id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await store.publish(id);
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: id, is_online: true },
    });
    return {
      tenant,
      id,
      host: `${tenant.consumer.subdomain}.localhost`,
      branchId: online.id,
    };
  }
  type Shop = Awaited<ReturnType<typeof liveShop>>;

  async function addProduct(
    shop: Shop,
    slug: string,
    name: string,
    price: number,
    stock: number,
    extra: { webPrice?: number; tax?: number } = {},
  ) {
    n += 1;
    const category = await createCategory(db, {
      consumer_id: shop.id,
      name: `Category ${slug}`,
    });
    await db.categoryWeb.create({
      data: {
        consumer_id: shop.id,
        category_id: category.id,
        slug: `cat-${slug}`,
      },
    });
    const row = await db.product.create({
      data: {
        consumer_id: shop.id,
        name,
        code: `SECRETCODE${n}`,
        category_id: category.id,
        tax: extra.tax ?? 0,
        tax_method: 'EXCLUSIVE',
      },
    });
    const variant = await createVariant(db, shop.tenant, {
      product_id: row.id,
      name: 'M',
      regular_price: price,
      wholesale_price: 1,
      is_default: true,
    });
    if (extra.webPrice !== undefined) {
      await db.variantWebPrice.create({
        data: {
          variant_id: variant.id,
          consumer_id: shop.id,
          price: extra.webPrice,
        },
      });
    }
    const batch = stock
      ? await createBatch(db, shop.tenant, {
          variant_id: variant.id,
          branch_id: shop.branchId,
          quantity: stock,
          cost_price: COST,
        })
      : null;
    await db.productWeb.create({
      data: {
        consumer_id: shop.id,
        product_id: row.id,
        slug,
        is_published: true,
        published_at: new Date(),
      },
    });
    return {
      variantId: variant.id,
      batchId: batch?.id ?? 0,
      productId: row.id,
    };
  }

  async function orderShop() {
    const shop = await liveShop();
    const tee = await addProduct(shop, 'tee', 'Classic Tee', 500, 10);
    return { shop, tee };
  }

  // ---------------------------------------------------------------- calls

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
    return `0171${String(1000000 + n).slice(-7)}`;
  };
  const nextKey = () => {
    n += 1;
    return `key-${String(n).padStart(6, '0')}-abcdefghij`;
  };
  const address = () => {
    visitor += 1;
    return `198.19.${Math.floor(visitor / 250)}.${visitor % 250}`;
  };

  const orderBody = (
    items: Array<{ variant_id: number; qty: number }>,
    over: Record<string, unknown> = {},
  ) => ({
    idempotency_key: nextKey(),
    items,
    customer: { name: 'Rina Akter', phone: nextPhone() },
    address: {
      line: 'House 5, Road 3, Dhanmondi',
      area: 'INSIDE_DHAKA',
      note: 'Call at the gate',
    },
    payment_method: 'COD',
    consent: { terms: true, marketing: true },
    ...over,
  });

  const place = (
    shop: { host: string },
    body: unknown,
    ip: string = address(),
  ) =>
    request(app.getHttpServer())
      .post('/api/v1/public/store/orders')
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Forwarded-For', ip)
      .send(body as object);

  const track = (
    shop: { host: string },
    order: string,
    phone: string,
    ip: string = address(),
  ) =>
    request(app.getHttpServer())
      .get('/api/v1/public/store/orders/track')
      .query({ order, phone })
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Forwarded-For', ip);

  const orderCount = (shopId: number) =>
    db.sale.count({ where: { consumer_id: shopId, is_online_order: true } });

  const batchOf = (id: number) =>
    db.inventoryBatch.findUniqueOrThrow({ where: { id } });

  // ---------------------------------------------------------------- placing

  it('[BE-SORD-001] {StoreOrdersService.place} (happy-path) a COD order is priced by the server, numbered W-1001 and holds stock in the Online branch', async () => {
    const { shop, tee } = await orderShop();
    const body = orderBody([{ variant_id: tee.variantId, qty: 2 }]);
    const response = await place(shop, body);
    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      order_number: 'W-1001',
      status: 'PENDING',
      subtotal: '1000.00',
      discount: '0.00',
      delivery: '80.00',
      total: '1080.00',
      currency: 'BDT',
      payment_method: 'COD',
      cod_amount: '1080.00',
      invoice_url: null,
      replayed: false,
    });
    expect(response.body.lines).toEqual([
      expect.objectContaining({
        variant_id: tee.variantId,
        product_name: 'Classic Tee',
        unit_price: '500.00',
        qty: 2,
        line_total: '1000.00',
      }),
    ]);
    expect(Date.parse(response.body.placed_at)).not.toBeNaN();

    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: 'W-1001' },
      include: { online_order_meta: true, payments: true, items: true },
    });
    expect(sale).toMatchObject({
      is_online_order: true,
      online_order_status: 'PENDING',
      stock_mode: 'HOLD_THEN_DEDUCT',
      stock_state: 'HELD',
      branch_id: shop.branchId,
      payment_status: 'due',
      customer_name: 'Rina Akter',
      customer_phone: body.customer.phone,
      confirmed_at: null,
      user_id: null,
    });
    expect(Number(sale.total_amount)).toBe(1080);
    expect(Number(sale.shipping_cost)).toBe(80);
    expect(Number(sale.cod_amount)).toBe(1080);
    expect(Number(sale.received_amount)).toBe(0);
    expect(sale.payments).toEqual([]);
    expect(sale.online_order_meta).toMatchObject({
      source: 'WEB',
      payment_method: 'COD',
      idempotency_key: body.idempotency_key,
      ship_address: 'House 5, Road 3, Dhanmondi',
      ship_area: 'INSIDE_DHAKA',
      ship_note: 'Call at the gate',
    });
    expect(sale.online_order_meta?.consent).toMatchObject({
      terms: true,
      marketing: true,
    });
    // Stock is held, not taken out
    expect(await batchOf(tee.batchId)).toMatchObject({
      quantity: 10,
      reserved_quantity: 2,
    });
    const customer = await db.customer.findFirstOrThrow({
      where: { consumer_id: shop.id, phone: body.customer.phone },
    });
    expect(sale.customer_id).toBe(customer.id);
    // It announces itself, but is not yet a sale: no invoice event before it is confirmed (D-091)
    const events = await db.outboxEvent.findMany({
      where: { consumer_id: shop.id },
    });
    expect(events.map((e) => e.event_type)).toEqual(['online_order.placed']);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop.id, action: 'order.placed' },
      }),
    ).toBe(1);

    // The next web order continues the numbering
    const second = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1 }]),
    );
    expect(second.body.order_number).toBe('W-1002');
  });

  it('[BE-SORD-002] {StoreOrdersService.place} (failure) a price, total, discount or order number sent by the browser is a 400 and nothing is created', async () => {
    const { shop, tee } = await orderShop();
    for (const extra of [
      { total: '1.00' },
      { order_number: 'W-1' },
      { discount: '500.00' },
      { delivery: '0.00' },
    ]) {
      const response = await place(
        shop,
        orderBody([{ variant_id: tee.variantId, qty: 1 }], extra),
      );
      expect(response.status).toBe(400);
      expect(response.body.statusCode).toBe(400);
    }
    const line = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1, price: 1 } as never]),
    );
    expect(line.status).toBe(400);
    expect(await orderCount(shop.id)).toBe(0);
  });

  it('[BE-SORD-003] {StoreOrdersService.place} (happy-path) the website price, tax, delivery area and automatic promotion are the server’s', async () => {
    const shop = await liveShop();
    const tee = await addProduct(shop, 'tee', 'Classic Tee', 500, 10, {
      webPrice: 400,
      tax: 10,
    });
    await createPromotion(db, shop.tenant, {
      variants: [tee.variantId],
      overrides: {
        auto_apply: true,
        scope: 'SINGLE_PRODUCT',
        name: 'Eid offer',
        discount_value: 10,
      },
    });
    const response = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 2 }], {
        address: { line: 'Village road, Sylhet', area: 'OUTSIDE_DHAKA' },
      }),
    );
    expect(response.status).toBe(201);
    // 2 x 400 + 10% tax = 880; promotion 10% of the pre-tax value, as the quote says
    const quoted = await request(app.getHttpServer())
      .post('/api/v1/public/store/quote')
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set('X-Forwarded-For', address())
      .send({
        items: [{ variant_id: tee.variantId, qty: 2 }],
        area: 'OUTSIDE_DHAKA',
      });
    expect(response.body).toMatchObject({
      subtotal: quoted.body.subtotal,
      discount: quoted.body.discount,
      delivery: '130.00',
      total: quoted.body.total,
    });
    expect(Number(quoted.body.discount)).toBeGreaterThan(0);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id },
      include: { items: true },
    });
    expect(Number(sale.total_amount)).toBe(Number(quoted.body.total));
    expect(sale.promotion_id).not.toBeNull();
    expect(Number(sale.discount_amount)).toBe(Number(quoted.body.discount));
    expect(sale.items).toHaveLength(1);
    expect(sale.items[0].applied_promotion_id).toBe(sale.promotion_id);
    expect(Number(sale.items[0].unit_price)).toBe(400);
    // The sale reads as the counter's: price + tax - discount + shipping = total
    expect(
      Number(sale.subtotal) -
        Number(sale.discount_amount) +
        Number(sale.tax_amount) +
        Number(sale.shipping_cost),
    ).toBeCloseTo(Number(sale.total_amount), 2);
  });

  it('[BE-SORD-004] {StoreOrdersService.place} (happy-path) the same idempotency key places one order; the retry answers 200 replayed', async () => {
    const { shop, tee } = await orderShop();
    const body = orderBody([{ variant_id: tee.variantId, qty: 3 }]);
    const first = await place(shop, body);
    const again = await place(shop, body);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      order_number: first.body.order_number,
      total: first.body.total,
      replayed: true,
    });
    expect(again.body.placed_at).toBe(first.body.placed_at);
    expect(await orderCount(shop.id)).toBe(1);
    expect((await batchOf(tee.batchId)).reserved_quantity).toBe(3);
  });

  it('[BE-SORD-005] {StoreOrdersService.place} (failure) two requests of one key at once place one order; the loser is a 409 or a replay', async () => {
    const { shop, tee } = await orderShop();
    const body = orderBody([{ variant_id: tee.variantId, qty: 1 }]);
    const [a, b] = await Promise.all([place(shop, body), place(shop, body)]);
    expect([a.status, b.status].sort()).toEqual(expect.arrayContaining([201]));
    for (const response of [a, b]) {
      expect([200, 201, 409]).toContain(response.status);
      if (response.status === 409) {
        expect(response.body.message).toBe(
          'Your order is being placed. Please wait a moment.',
        );
      }
    }
    expect(await orderCount(shop.id)).toBe(1);
    expect((await batchOf(tee.batchId)).reserved_quantity).toBe(1);
  });

  it('[BE-SORD-006] {StoreOrdersService.place} (failure) a key is the visitor’s own: another phone cannot read the order with it', async () => {
    const { shop, tee } = await orderShop();
    const body = orderBody([{ variant_id: tee.variantId, qty: 1 }]);
    expect((await place(shop, body)).status).toBe(201);
    const stolen = await place(shop, {
      ...body,
      customer: { name: 'Someone', phone: nextPhone() },
    });
    expect(stolen.status).toBe(400);
    expect(stolen.body.message).toBe(REFUSED);
    expect(JSON.stringify(stolen.body)).not.toContain('W-1001');
  });

  it('[BE-SORD-007] {StoreOrdersService.place} (failure) more than the Online branch can sell is a 409 in plain words and nothing is held', async () => {
    const { shop, tee } = await orderShop();
    const response = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 11 }]),
    );
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      statusCode: 409,
      message: 'Only 10 left of Classic Tee (M). Please update your cart.',
    });
    expect(await orderCount(shop.id)).toBe(0);
    expect((await batchOf(tee.batchId)).reserved_quantity).toBe(0);
    // Stock in another branch is not for sale online
    const counter = shop.tenant.branches[0];
    await createBatch(db, shop.tenant, {
      variant_id: tee.variantId,
      branch_id: counter.id,
      quantity: 50,
      cost_price: COST,
    });
    const still = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 11 }]),
    );
    expect(still.status).toBe(409);
  });

  it('[BE-SORD-008] {StoreOrdersService.place} (failure) the last unit goes to one of two orders, the other is told it is gone', async () => {
    const shop = await liveShop();
    const last = await addProduct(shop, 'last', 'Last One', 300, 1);
    const [a, b] = await Promise.all([
      place(shop, orderBody([{ variant_id: last.variantId, qty: 1 }])),
      place(shop, orderBody([{ variant_id: last.variantId, qty: 1 }])),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.message).toMatch(/Please update your cart\.$/);
    expect(await orderCount(shop.id)).toBe(1);
    expect(await batchOf(last.batchId)).toMatchObject({
      quantity: 1,
      reserved_quantity: 1,
    });
  });

  it('[BE-SORD-009] {StoreOrdersService.place} (failure) (cross-tenant) another shop’s variant is refused and a draft store takes no order', async () => {
    const { shop, tee } = await orderShop();
    const other = await liveShop();
    const theirs = await addProduct(other, 'theirs', 'Theirs', 100, 5);
    const foreign = await place(
      shop,
      orderBody([{ variant_id: theirs.variantId, qty: 1 }]),
    );
    expect(foreign.status).toBe(400);
    expect(foreign.body.message).toBe(
      'One of the items is no longer available.',
    );
    expect(await orderCount(other.id)).toBe(0);
    expect(await orderCount(shop.id)).toBe(0);

    await store.unpublish(shop.id);
    const draft = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1 }]),
    );
    expect(draft.status).toBe(404);
    expect(draft.body.message).toBe('Store not found.');
    const unknown = await place(
      { host: 'nobody.localhost' },
      orderBody([{ variant_id: tee.variantId, qty: 1 }]),
    );
    expect(unknown.status).toBe(404);
  });

  it('[BE-SORD-010] {StoreOrdersService.nationalPhone} (happy-path) {StoreOrdersService.place} the phone is stored as 01XXXXXXXXX and finds the shop’s customer however it is typed', async () => {
    const { shop, tee } = await orderShop();
    const existing = await createCustomer(db, {
      consumer_id: shop.id,
      name: 'Old Name',
      phone: '+8801712000111',
    });
    const response = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1 }], {
        customer: { name: 'New Name', phone: '8801712000111' },
      }),
    );
    expect(response.status).toBe(201);
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id },
    });
    expect(sale.customer_id).toBe(existing.id);
    expect(sale.customer_phone).toBe('01712000111');
    expect(await db.customer.count({ where: { consumer_id: shop.id } })).toBe(
      1,
    );
    expect(
      (await db.customer.findUniqueOrThrow({ where: { id: existing.id } }))
        .name,
    ).toBe('Old Name');
    // A customer of another shop with the same phone is not this shop's
    const other = await liveShop();
    await createCustomer(db, { consumer_id: other.id, phone: '01712000222' });
    const mine = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1 }], {
        customer: { name: 'Fresh', phone: '01712000222' },
      }),
    );
    expect(mine.status).toBe(201);
    const fresh = await db.customer.findFirstOrThrow({
      where: { consumer_id: shop.id, phone: '01712000222' },
    });
    expect(fresh.name).toBe('Fresh');
    expect(
      context.moduleRef
        .get(StoreOrdersService, { strict: false })
        .nationalPhone('+88 017-1200-0333'),
    ).toBe('01712000333');
  });

  it('[BE-SORD-011] {StoreOrdersService.nationalPhone} (failure) a phone that is not a Bangladesh mobile and bad fields are readable 400s', async () => {
    const { shop, tee } = await orderShop();
    const items = [{ variant_id: tee.variantId, qty: 1 }];
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ customer: { name: 'A', phone: '12345' } }, /Bangladesh mobile/],
      [{ customer: { name: 'A', phone: '+14155550123' } }, /Bangladesh mobile/],
      [{ customer: { name: '', phone: nextPhone() } }, /name/i],
      [{ consent: { terms: false } }, /terms/i],
      [{ payment_method: 'CARD' }, /Choose how you will pay/],
      [{ idempotency_key: 'short' }, /order reference/],
      [{ address: { line: 'x', area: 'INSIDE_DHAKA' } }, /address/i],
      [
        { address: { line: 'Road 5, Dhaka', area: 'MARS' } },
        /inside or outside/i,
      ],
    ];
    for (const [over, message] of cases) {
      const response = await place(shop, orderBody(items, over));
      expect({ over, status: response.status }).toEqual({ over, status: 400 });
      expect(response.body.message).toMatch(message);
      expect(response.body.statusCode).toBe(400);
    }
    expect((await place(shop, { ...orderBody(items), items: [] })).status).toBe(
      400,
    );
    expect(await orderCount(shop.id)).toBe(0);
    expect(() =>
      context.moduleRef
        .get(StoreOrdersService, { strict: false })
        .nationalPhone('abc'),
    ).toThrow(/Bangladesh mobile/);
  });

  // ---------------------------------------------------------------- fake-order controls

  it('[BE-SORD-020] {StoreOrdersService.place} (failure) a blocked phone gets the neutral 400, in any written form, and no order', async () => {
    const { shop, tee } = await orderShop();
    await db.storeBlockedPhone.create({
      data: { consumer_id: shop.id, phone: '01712999000', reason: 'fake' },
    });
    for (const phone of ['01712999000', '+8801712999000', '8801712999000']) {
      const response = await place(
        shop,
        orderBody([{ variant_id: tee.variantId, qty: 1 }], {
          customer: { name: 'Fake', phone },
        }),
      );
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        statusCode: 400,
        message: REFUSED,
        error: 'Bad Request',
      });
    }
    expect(await orderCount(shop.id)).toBe(0);
    // Another shop's block list does not apply here
    const other = await liveShop();
    await db.storeBlockedPhone.create({
      data: { consumer_id: other.id, phone: '01712999001' },
    });
    const ok = await place(
      shop,
      orderBody([{ variant_id: tee.variantId, qty: 1 }], {
        customer: { name: 'Fine', phone: '01712999001' },
      }),
    );
    expect(ok.status).toBe(201);
  });

  it('[BE-SORD-021] {StoreOrdersService.place} (failure) with Turnstile on, a missing, refused or unreachable check is the same neutral 400; a passed one orders', async () => {
    const { shop, tee } = await orderShop();
    jest
      .spyOn(config, 'turnstileSecret', 'get')
      .mockReturnValue('turnstile-secret');
    jest
      .spyOn(config, 'turnstileVerifyUrl', 'get')
      .mockReturnValue('http://turnstile.test/verify');
    const calls: Array<{ body: string }> = [];
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation((_url, init) => {
        const body = ((init as RequestInit).body as URLSearchParams).toString();
        calls.push({ body });
        const token = new URLSearchParams(body).get('response');
        if (token === 'down') return Promise.reject(new Error('offline'));
        return Promise.resolve(
          new Response(JSON.stringify({ success: token === 'good' }), {
            status: 200,
          }),
        );
      });
    const items = [{ variant_id: tee.variantId, qty: 1 }];
    for (const turnstile_token of [undefined, 'bad', 'down']) {
      const response = await place(shop, orderBody(items, { turnstile_token }));
      expect(response.status).toBe(400);
      expect(response.body.message).toBe(REFUSED);
    }
    expect(await orderCount(shop.id)).toBe(0);
    const ok = await place(
      shop,
      orderBody(items, { turnstile_token: 'good' }),
      '203.0.113.9',
    );
    expect(ok.status).toBe(201);
    const last = new URLSearchParams(calls[calls.length - 1].body);
    expect(last.get('secret')).toBe('turnstile-secret');
    expect(last.get('remoteip')).toBe('203.0.113.9');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(
      context.moduleRef.get(TurnstileService, { strict: false }).enabled,
    ).toBe(true);
  });

  it('[BE-SORD-022] {StoreOrdersService.place} (failure) the 6th order of one phone in a minute and the 11th of one visitor are 429 with Retry-After', async () => {
    const { shop } = await orderShop();
    const tee = await addProduct(shop, 'plenty', 'Plenty', 100, 100);
    const items = [{ variant_id: tee.variantId, qty: 1 }];
    const phone = nextPhone();
    for (let i = 0; i < 5; i++) {
      const ok = await place(
        shop,
        orderBody(items, { customer: { name: 'Rina', phone } }),
      );
      expect(ok.status).toBe(201);
    }
    const limited = await place(
      shop,
      orderBody(items, { customer: { name: 'Rina', phone } }),
    );
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body).toMatchObject({ statusCode: 429 });
    expect(await orderCount(shop.id)).toBe(5);

    const ip = '198.51.100.77';
    for (let i = 0; i < 10; i++) {
      const response = await place(shop, orderBody(items), ip);
      expect(response.status).toBe(201);
    }
    const over = await place(shop, orderBody(items), ip);
    expect(over.status).toBe(429);
    expect(over.headers['retry-after']).toBeDefined();
  });

  // ---------------------------------------------------------------- tracking

  async function placed(shop: Shop, tee: { variantId: number }, qty = 1) {
    const body = orderBody([{ variant_id: tee.variantId, qty }]);
    const response = await place(shop, body);
    expect(response.status).toBe(201);
    return {
      number: response.body.order_number as string,
      phone: body.customer.phone,
    };
  }

  it('[BE-SORD-030] {StoreOrdersService.track} (happy-path) follows the order through the staff statuses and never shows what the customer must not see', async () => {
    const { shop, tee } = await orderShop();
    const { number, phone } = await placed(shop, tee, 2);
    const saleId = (
      await db.sale.findFirstOrThrow({
        where: { consumer_id: shop.id, sale_number: number },
      })
    ).id;

    const first = await track(shop, number, phone);
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toMatchObject({
      order_number: number,
      status: 'PLACED',
      status_label: 'We received your order',
      subtotal: '1000.00',
      delivery: '80.00',
      total: '1080.00',
      payment_label: 'Cash on delivery: pay ৳1,080 when it arrives',
      address_summary: 'Inside Dhaka',
    });
    expect(first.body.lines).toEqual([
      {
        product_name: 'Classic Tee',
        variant_name: 'M',
        qty: 2,
        unit_price: '500.00',
        line_total: '1000.00',
        image: null,
      },
    ]);
    expect(
      first.body.timeline.map((t: { status: string }) => t.status),
    ).toEqual(['PLACED']);
    // Never: phone, full address, customer id, cost, branch, staff, notes, codes
    const text = JSON.stringify(first.body);
    for (const secret of [
      phone,
      'Dhanmondi',
      'Road 3',
      'gate',
      'Rina',
      String(COST),
      'SECRETCODE',
      'consumer',
      'branch',
      'customer_id',
      'user',
    ]) {
      expect(text).not.toContain(secret);
    }

    const expectStatus = async (
      internal:
        | 'CONFIRMED'
        | 'PROCESSING'
        | 'OUT_FOR_DELIVERY'
        | 'DELIVERED'
        | 'CANCELLED'
        | 'RETURNED',
      status: string,
      label: string,
    ) => {
      await sales.updateOnlineOrderStatus(
        saleId,
        { status: internal } as never,
        shop.id,
        shop.tenant.adminUser.id,
      );
      const response = await track(shop, number, phone);
      expect(response.body).toMatchObject({ status, status_label: label });
      return response.body;
    };
    const confirmed = await expectStatus('CONFIRMED', 'CONFIRMED', 'Confirmed');
    expect(confirmed.timeline.map((t: { status: string }) => t.status)).toEqual(
      ['PLACED', 'CONFIRMED'],
    );
    await expectStatus('PROCESSING', 'CONFIRMED', 'Confirmed');
    await expectStatus(
      'OUT_FOR_DELIVERY',
      'OUT_FOR_DELIVERY',
      'Out for delivery',
    );
    const delivered = await expectStatus('DELIVERED', 'DELIVERED', 'Delivered');
    expect(delivered.timeline.at(-1)).toMatchObject({ status: 'DELIVERED' });
    await expectStatus('RETURNED', 'CANCELLED', 'Cancelled');
  });

  it('[BE-SORD-031] {StoreOrdersService.track} (failure) an unknown order, a wrong phone, another shop’s order, a POS sale and a malformed number are one 404', async () => {
    const { shop, tee } = await orderShop();
    const { number, phone } = await placed(shop, tee);
    // Another shop has a W-1001 of its own, for another phone: this shop's phone does not open it either
    const other = await liveShop();
    await placed(other, await addProduct(other, 'theirs', 'Theirs', 100, 5));
    const expected = {
      statusCode: 404,
      message: NOT_FOUND,
      error: 'Not Found',
    };
    // An online order made at the counter (not a W- number) is not a web order, whoever asks
    const counter = await placed(shop, tee);
    await db.sale.updateMany({
      where: { consumer_id: shop.id, sale_number: counter.number },
      data: { sale_number: 'SAL-20261201-0001' },
    });
    const attempts: Array<[typeof shop, string, string]> = [
      [shop, 'SAL-20261201-0001', counter.phone],
      [shop, 'W-9999', phone],
      [shop, 'W-1001', '01799999999'],
      [shop, 'W-1001', 'not a phone'],
      [shop, "W-1001' OR 1=1", phone],
      [other, number, phone],
    ];
    // A web order placed in another shop with the same number does not open this one's
    for (const [target, order, who] of attempts) {
      const response = await track(target, order, who);
      expect({
        order,
        who,
        status: response.status,
        body: response.body,
      }).toEqual({
        order,
        who,
        status: 404,
        body: expected,
      });
    }
    // Unknown and draft stores
    expect(
      (await track({ host: 'nobody.localhost' }, number, phone)).status,
    ).toBe(404);
    await store.unpublish(shop.id);
    const draft = await track(shop, number, phone);
    expect(draft.status).toBe(404);
    expect(draft.body.message).toBe('Store not found.');
  });

  it('[BE-SORD-032] {StoreOrdersService.track} (failure) a deleted order cannot be tracked, and 11 lookups of one phone in a minute are a 429', async () => {
    const { shop, tee } = await orderShop();
    const { number, phone } = await placed(shop, tee);
    for (let i = 0; i < 10; i++) {
      const ok = await track(shop, number, phone);
      expect(ok.status).toBe(200);
    }
    const limited = await track(shop, number, phone);
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();

    const second = await placed(shop, tee);
    const secondSale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, sale_number: second.number },
    });
    await sales.softDelete(
      secondSale.id,
      shop.id,
      shop.tenant.adminUser.id,
      {},
    );
    const gone = await track(shop, second.number, second.phone);
    expect(gone.status).toBe(404);
  });

  it('[BE-SORD-033] a visitor who sees 20 tracking lookups from one address a minute is limited per address, and an unsigned call is a 403', async () => {
    const { shop } = await orderShop();
    const ip = '198.51.100.88';
    for (let i = 0; i < 20; i++) {
      expect((await track(shop, 'W-1001', nextPhone(), ip)).status).toBe(404);
    }
    expect((await track(shop, 'W-1001', nextPhone(), ip)).status).toBe(429);
    const unsigned = await request(app.getHttpServer())
      .get('/api/v1/public/store/orders/track')
      .query({ order: 'W-1001', phone: '01712345678' });
    expect(unsigned.status).toBe(403);
    const unsignedPost = await request(app.getHttpServer())
      .post('/api/v1/public/store/orders')
      .send({});
    expect(unsignedPost.status).toBe(403);
  });

  // ---------------------------------------------------------------- the POS side

  it('[BE-SORD-040] a web order shows in Online Orders with its address, confirming it holds the stock, counts the sale and sends the invoice event once, cancelling releases the hold', async () => {
    const { shop, tee } = await orderShop();
    const { number } = await placed(shop, tee, 2);
    const list = await sales.findAllOnlineOrders({}, shop.id);
    expect(list.data).toHaveLength(1);
    expect(list.data[0]).toMatchObject({
      sale_number: number,
      customer_name: 'Rina Akter',
      stock_state: 'HELD',
    });
    expect(list.data[0].online_order_meta).toMatchObject({
      source: 'WEB',
      ship_address: 'House 5, Road 3, Dhanmondi',
      ship_area: 'INSIDE_DHAKA',
    });
    const saleId = list.data[0].id;
    await sales.updateOnlineOrderStatus(
      saleId,
      { status: 'CONFIRMED' } as never,
      shop.id,
      null,
    );
    const events = await db.outboxEvent.findMany({
      where: { consumer_id: shop.id, event_type: 'sale.created' },
    });
    expect(events).toHaveLength(1);
    expect(await batchOf(tee.batchId)).toMatchObject({
      quantity: 10,
      reserved_quantity: 2,
    });
    await sales.updateOnlineOrderStatus(
      saleId,
      { status: 'CANCELLED' } as never,
      shop.id,
      null,
    );
    expect(await batchOf(tee.batchId)).toMatchObject({
      quantity: 10,
      reserved_quantity: 0,
    });
  });

  it('[BE-SORD-041] (cross-tenant) Online Orders of one shop never list another shop’s web orders', async () => {
    const { shop, tee } = await orderShop();
    const other = await liveShop();
    await placed(shop, tee);
    const list = await sales.findAllOnlineOrders({}, other.id);
    expect(list.data).toEqual([]);
  });
  // ---------------------------------------------------------------- promo codes

  /** The shop's plan gets Campaigns, and a promotion (not applied automatically) with a code for the Tee */
  async function codeShop(
    code: Partial<{
      max_redemptions: number | null;
      expires_at: Date | null;
      active: boolean;
      phone: string | null;
    }> = {},
    promo: Record<string, unknown> = {},
    branches?: number[],
  ) {
    const { shop, tee } = await orderShop();
    const row = await db.consumer.findUniqueOrThrow({
      where: { id: shop.id },
      select: { plan_id: true },
    });
    await db.planFeature.create({
      data: { plan_id: row.plan_id, feature_key: 'campaigns' },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const promotion = await createPromotion(db, shop.tenant, {
      variants: [tee.variantId],
      branches,
      overrides: {
        auto_apply: false,
        scope: 'SINGLE_PRODUCT',
        discount_value: 10,
        ...promo,
      },
    });
    const made = await db.promoCode.create({
      data: {
        consumer_id: shop.id,
        promotion_id: promotion.id,
        code: 'EID10',
        max_redemptions: 5,
        ...code,
      },
    });
    return { shop, tee, promotion, code: made };
  }
  const codeOrder = (
    tee: { variantId: number },
    over: Record<string, unknown> = {},
  ) =>
    orderBody([{ variant_id: tee.variantId, qty: 2 }], {
      promo_code: 'eid10',
      ...over,
    });
  const useOf = (id: number) =>
    db.promoCode.findUniqueOrThrow({ where: { id } });

  it('[BE-SORD-070] {StoreOrdersService.place} (happy-path) a typed promo code prices the order and its use is counted with the order', async () => {
    const { shop, tee, code, promotion } = await codeShop();
    const response = await place(shop, codeOrder(tee));
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      subtotal: '1000.00',
      discount: '100.00',
      total: '980.00',
    });
    expect(await useOf(code.id)).toMatchObject({ redeemed_count: 1 });
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, is_online_order: true },
    });
    expect(sale.promotion_id).toBe(promotion.id);
    expect(
      await db.promoCodeRedemption.findUniqueOrThrow({
        where: { sale_id: sale.id },
      }),
    ).toMatchObject({ promo_code_id: code.id });
  });

  it('[BE-SORD-071] {StoreOrdersService.place} (failure) an unknown, expired or used-up code refuses the order, in words, and takes no stock', async () => {
    const { shop, tee, code } = await codeShop({
      max_redemptions: 1,
    });
    const unknown = await place(shop, codeOrder(tee, { promo_code: 'NOPE' }));
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toBe(
      'That promo code is not valid. Remove the code to place the order.',
    );
    expect((await place(shop, codeOrder(tee))).status).toBe(201);
    const second = await place(shop, codeOrder(tee));
    expect(second.status).toBe(400);
    expect(second.body.message).toBe(
      'That promo code has been used up. Remove the code to place the order.',
    );
    await db.promoCode.update({
      where: { id: code.id },
      data: { max_redemptions: null, expires_at: new Date('2021-01-01') },
    });
    const expired = await place(shop, codeOrder(tee));
    expect(expired.status).toBe(400);
    expect(expired.body.message).toBe(
      'That promo code has expired. Remove the code to place the order.',
    );
    expect(await orderCount(shop.id)).toBe(1);
    expect((await batchOf(tee.batchId)).reserved_quantity).toBe(2);
  });

  it('[BE-SORD-072] {StoreOrdersService.place} (cross-tenant) a code of another shop, or one for another customer, is "not valid" like any guess', async () => {
    const { shop, tee } = await codeShop({ phone: '8801999999999' });
    const other = await orderShop();
    const forOther = await place(
      other.shop,
      orderBody([{ variant_id: other.tee.variantId, qty: 1 }], {
        promo_code: 'EID10',
      }),
    );
    expect(forOther.status).toBe(400);
    expect(forOther.body.message).toContain('That promo code is not valid.');
    const wrongBuyer = await place(shop, codeOrder(tee));
    expect(wrongBuyer.status).toBe(400);
    expect(wrongBuyer.body.message).toContain('That promo code is not valid.');
    expect(await orderCount(shop.id)).toBe(0);
  });

  it('[BE-SORD-073] {StoreOrdersService.place} (failure) a code whose offer is for the counter only is refused on the website, and works once the Online branch is ticked', async () => {
    const { shop, tee, promotion } = await codeShop(
      {},
      { branch_specific: true },
    );
    const counter = shop.tenant.branches[0];
    await db.promotionBranch.create({
      data: { promotion_id: promotion.id, branch_id: counter.id },
    });
    const refused = await place(shop, codeOrder(tee));
    expect(refused.status).toBe(400);
    expect(await orderCount(shop.id)).toBe(0);
    await db.promotionBranch.create({
      data: { promotion_id: promotion.id, branch_id: shop.branchId },
    });
    expect((await place(shop, codeOrder(tee))).status).toBe(201);
  });

  it('[BE-SORD-074] {StoreOrdersService.place} {SalesService.updateOnlineOrderStatus} (happy-path) a retried order uses the code once, and cancelling the order gives the use back', async () => {
    const { shop, tee, code } = await codeShop();
    const body = codeOrder(tee);
    expect((await place(shop, body)).status).toBe(201);
    const again = await place(shop, body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(await useOf(code.id)).toMatchObject({ redeemed_count: 1 });
    const sale = await db.sale.findFirstOrThrow({
      where: { consumer_id: shop.id, is_online_order: true },
    });
    await sales.updateOnlineOrderStatus(
      sale.id,
      { status: 'CANCELLED' } as never,
      shop.id,
      shop.tenant.adminUser.id,
    );
    expect(await useOf(code.id)).toMatchObject({ redeemed_count: 0 });
    expect(await db.promoCodeRedemption.count()).toBe(0);
  });

  it('[BE-SORD-075] {StoreOrdersService.place} (failure) two orders racing for the last use of a code: one wins, the other is refused and holds no stock', async () => {
    const { shop, tee, code } = await codeShop({ max_redemptions: 1 });
    const [a, b] = await Promise.all([
      place(shop, codeOrder(tee)),
      place(shop, codeOrder(tee)),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    expect(await useOf(code.id)).toMatchObject({ redeemed_count: 1 });
    expect(await orderCount(shop.id)).toBe(1);
    expect((await batchOf(tee.batchId)).reserved_quantity).toBe(2);
  });
});
