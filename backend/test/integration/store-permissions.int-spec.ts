import { NestExpressApplication } from '@nestjs/platform-express';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { StoreService } from '../../src/store/store.service';
import { seedPermissionCatalog } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma } from '../helpers/db';
import { newWorld, World } from '../helpers/domain';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

/** D-110: viewing and managing web orders, online payments, SEO, promotions and web offers are separate permissions */
describe('store permissions: orders, payments, SEO, promotions, web offers (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
  let w: World;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    consumers = context.moduleRef.get(ConsumerService, { strict: false });
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    w = await newWorld(db, { app, get }, { branches: 1 });
    await seedPermissionCatalog(db);
  });
  afterEach(async () => {
    await w.check();
    expect(await findViolations(db)).toEqual([]);
  });

  const cid = () => w.tenant.consumer.id;

  /** The shop's plan holds every permission; `store` decides whether it also has the Online Store (and so an Online branch) */
  async function planWith(store: boolean) {
    n += 1;
    const every = await db.permission.findMany({ select: { id: true } });
    const plan = await db.plan.create({
      data: {
        name: `Perm plan ${n}`,
        price: 10,
        permissions: { create: every.map((p) => ({ permission_id: p.id })) },
        features: {
          create: store
            ? [
                { feature_key: 'online_store' },
                { feature_key: 'campaigns' },
                { feature_key: 'messaging.sms' },
                { feature_key: 'messaging.email' },
              ]
            : [],
        },
      },
    });
    await consumers.update(cid(), { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    if (store) {
      await context.moduleRef
        .get(StoreService, { strict: false })
        .publish(cid());
    }
  }
  const as = async (permissions: string[]) =>
    api(app).as(await w.tenant.user(permissions as never[]));

  /** An online order: placed on the website (`web`) or entered by staff */
  async function onlineOrder(web: boolean) {
    const variant = await w.stock({
      price: 500,
      batches: [{ qty: 50, cost: 100 }],
    });
    const sale = await w.sell(
      [{ variant, qty: 1 }],
      { is_online_order: true },
      null,
    );
    if (web) {
      n += 1;
      await db.onlineOrderMeta.create({
        data: {
          consumer_id: cid(),
          sale_id: sale.id,
          source: 'WEB',
          payment_method: 'MANUAL_BKASH',
          idempotency_key: `perm-key-${n}-0001`,
        },
      });
    }
    return sale as { id: number; sale_number: string };
  }
  const numbers = (body: { data: Array<{ sale_number: string }> }) =>
    body.data.map((row) => row.sale_number).sort();

  // -------------------------------------------------------------- web orders

  it('[BE-PERM-100] (happy-path) without "View web orders" the Online Orders list and its figures leave out orders placed on the website, and keep the ones staff entered', async () => {
    const web = await onlineOrder(true);
    const manual = await onlineOrder(false);
    await planWith(true);
    const salesOnly = await as(['sales']);
    const listed = await salesOnly.get('/consumer/sales/online-orders/list');
    expect(listed.status).toBe(200);
    expect(numbers(listed.body)).toEqual([manual.sale_number]);
    const stats = await salesOnly.get('/consumer/sales/online-orders/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.by_status.pending.count).toBe(1);

    const viewer = await as(['sales', 'online_store.orders.view']);
    expect(
      numbers((await viewer.get('/consumer/sales/online-orders/list')).body),
    ).toEqual([manual.sale_number, web.sale_number].sort());
    expect(
      (await viewer.get('/consumer/sales/online-orders/stats')).body.by_status
        .pending.count,
    ).toBe(2);
    // Managing includes seeing, so a role with only the manage key is not left with an empty list
    const manager = await as(['sales', 'online_store.orders']);
    expect(
      numbers((await manager.get('/consumer/sales/online-orders/list')).body),
    ).toEqual([manual.sale_number, web.sale_number].sort());
  });

  it('[BE-PERM-101] {SalesService.updateOnlineOrderStatus} (failure) changing the status of a web order needs "Manage web orders"; a view-only role is refused with a readable message and nothing changes', async () => {
    const web = await onlineOrder(true);
    await planWith(true);
    const viewer = await as(['sales', 'online_store.orders.view']);
    const refused = await viewer.patch(
      `/consumer/sales/online-orders/${web.id}/status`,
      { status: 'CONFIRMED' },
    );
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      'You need the Manage web orders permission to change an order placed on the website.',
    );
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: web.id } }))
        .online_order_status,
    ).toBe('PENDING');
    const manager = await as([
      'sales',
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const done = await manager.patch(
      `/consumer/sales/online-orders/${web.id}/status`,
      { status: 'CONFIRMED' },
    );
    expect(done.status).toBe(200);
    expect(done.body.online_order_status).toBe('CONFIRMED');
  });

  it('[BE-PERM-102] {SalesService.updateOnlineOrderStatus} (regression) an online order staff entered by hand is changed with Sales alone, exactly as before', async () => {
    const manual = await onlineOrder(false);
    await planWith(true);
    const cashier = await as(['sales']);
    const done = await cashier.patch(
      `/consumer/sales/online-orders/${manual.id}/status`,
      { status: 'CONFIRMED' },
    );
    expect(done.status).toBe(200);
    expect(done.body.online_order_status).toBe('CONFIRMED');
  });

  it('[BE-PERM-103] (regression) a shop without the Online Store keeps handling its web orders with Sales alone (it has no way to hold the new keys)', async () => {
    await planWith(false);
    const web = await onlineOrder(true);
    const cashier = await as(['sales']);
    expect(
      numbers((await cashier.get('/consumer/sales/online-orders/list')).body),
    ).toEqual([web.sale_number]);
    const done = await cashier.patch(
      `/consumer/sales/online-orders/${web.id}/status`,
      { status: 'CONFIRMED' },
    );
    expect(done.status).toBe(200);
  });

  it('[BE-PERM-104] (failure) the blocked numbers can be seen with "View web orders", and added or removed only with "Manage web orders"', async () => {
    await planWith(true);
    const manager = await as([
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const added = await manager.post('/consumer/store/blocked-phones', {
      phone: '01712000001',
    });
    expect(added.status).toBe(201);
    const viewer = await as(['online_store.orders.view']);
    expect(
      (await viewer.get('/consumer/store/blocked-phones')).body,
    ).toHaveLength(1);
    expect(
      (
        await viewer.post('/consumer/store/blocked-phones', {
          phone: '01712000002',
        })
      ).status,
    ).toBe(403);
    expect(
      (await viewer.delete(`/consumer/store/blocked-phones/${added.body.id}`))
        .status,
    ).toBe(403);
    const managerOnly = await as(['online_store.orders']);
    expect(
      (await managerOnly.get('/consumer/store/blocked-phones')).status,
    ).toBe(403);
  });

  // ------------------------------------------------------------ payments

  it('[BE-PERM-110] (happy-path) the payment window needs "View online payments"; it offers refund and "check again" only to the people who may use them', async () => {
    const web = await onlineOrder(true);
    await planWith(true);
    const path = `/consumer/store/payments/orders/${web.id}`;
    // Handling orders alone no longer opens the window
    expect((await (await as(['online_store.orders'])).get(path)).status).toBe(
      403,
    );

    const viewer = await as(['online_store.payments.view']);
    const seen = await viewer.get(path);
    expect(seen.status).toBe(200);
    expect(seen.body.access).toEqual({ manage_order: false, refund: false });
    expect(seen.body.can_verify_manual).toBe(false);
    expect(seen.body.refund).toBeNull();

    const handler = await as([
      'online_store.orders',
      'online_store.payments.view',
    ]);
    const handled = await handler.get(path);
    expect(handled.body.access).toEqual({ manage_order: true, refund: false });
    // a send-money order with money still owed: the handler may verify it, the viewer may not
    expect(handled.body.can_verify_manual).toBe(true);

    const refunder = await as([
      'online_store.payments.view',
      'online_store.payments.refund',
    ]);
    expect((await refunder.get(path)).body.access).toEqual({
      manage_order: false,
      refund: true,
    });
  });

  it('[BE-PERM-111] (failure) verifying a send-money payment and asking the gateway again need "Manage web orders", as before; viewing or managing payments is not enough', async () => {
    const web = await onlineOrder(true);
    await planWith(true);
    const verify = `/consumer/store/payments/orders/${web.id}/verify-manual`;
    const check = `/consumer/store/payments/orders/${web.id}/attempts/pa_x/check`;
    for (const permissions of [
      ['online_store.orders.view'],
      ['online_store.payments.view'],
      ['online_store.payments'],
      ['online_store.payments.refund'],
    ]) {
      const session = await as(permissions);
      expect((await session.post(verify, {})).status).toBe(403);
      expect((await session.post(check, {})).status).toBe(403);
    }
    const handler = await as([
      'online_store.orders',
      'online_store.payments.view',
    ]);
    const verified = await handler.post(verify, {});
    expect(verified.status).toBe(200);
    expect(verified.body.payment_status).toBe('paid');
    expect(verified.body.access.manage_order).toBe(true);
    // the check reaches the order and says plainly that the payment is not found
    const unknown = await handler.post(check, {});
    expect(unknown.status).toBe(404);
  });

  it('[BE-PERM-112] (failure) refunding and sending a refund again need "Refund online payments"; managing the payment settings is not enough', async () => {
    const web = await onlineOrder(true);
    await planWith(true);
    const manager = await as([
      'online_store.payments',
      'online_store.payments.view',
      'online_store.orders',
    ]);
    expect(
      (
        await manager.post(`/consumer/store/payments/orders/${web.id}/refund`, {
          amount: 10,
        })
      ).status,
    ).toBe(403);
    expect(
      (await manager.post('/consumer/store/payments/refunds/1/retry', {}))
        .status,
    ).toBe(403);
    const refunder = await as(['online_store.payments.refund']);
    // allowed through the permission check: the order has nothing to refund, which is a 400 of its own
    const tried = await refunder.post(
      `/consumer/store/payments/orders/${web.id}/refund`,
      {
        amount: 10,
      },
    );
    expect(tried.status).toBe(400);
    expect(
      (await refunder.post('/consumer/store/payments/refunds/999999/retry', {}))
        .status,
    ).toBe(404);
  });

  it('[BE-PERM-113] (failure) the Payments screen opens with "View online payments"; switching a gateway or a method needs "Manage online payments"', async () => {
    await planWith(true);
    expect(
      (
        await (
          await as(['online_store.orders'])
        ).get('/consumer/store/payments')
      ).status,
    ).toBe(403);
    const viewer = await as(['online_store.payments.view']);
    expect((await viewer.get('/consumer/store/payments')).status).toBe(200);
    expect(
      (
        await viewer.patch('/consumer/store/payments/gateways/sslcommerz', {
          enabled: false,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await viewer.patch('/consumer/store/payments/manual/bkash', {
          enabled: false,
        })
      ).status,
    ).toBe(403);
    const manager = await as([
      'online_store.payments',
      'online_store.payments.view',
    ]);
    expect(
      (
        await manager.patch('/consumer/store/payments/manual/bkash', {
          enabled: false,
        })
      ).status,
    ).toBe(200);
  });

  // ---------------------------------------------------------------- SEO

  it('[BE-PERM-120] (failure) the SEO screen is readable with "View Online Store"; changing it needs "Edit SEO & Google"', async () => {
    await planWith(true);
    const viewer = await as(['online_store.view']);
    expect((await viewer.get('/consumer/store/seo')).status).toBe(200);
    expect(
      (await viewer.patch('/consumer/store/seo', { meta_title: 'Hello' }))
        .status,
    ).toBe(403);
    const editor = await as(['online_store.view', 'online_store.seo']);
    expect((await editor.patch('/consumer/store/seo', {})).status).not.toBe(
      403,
    );
  });

  // ----------------------------------------------------------- promotions

  const promotion = (variantId: number, extra: object = {}) => ({
    name: `Offer ${(n += 1)}`,
    scope: 'SINGLE_PRODUCT',
    discount_type: 'percentage',
    discount_value: 10,
    start_date: '2026-01-01T00:00:00.000Z',
    end_date: '2040-01-01T00:00:00.000Z',
    variant_ids: [variantId],
    ...extra,
  });

  it('[BE-PERM-130] (regression) every cashier still sees the live promotions at the counter; the list, the rules and the figures need "View promotions"; changing them needs "Manage promotions"', async () => {
    await planWith(false);
    const variant = await w.stock({
      price: 100,
      batches: [{ qty: 50, cost: 10 }],
    });
    const admin = api(app).as(w.tenant.adminUser);
    const made = await admin.post(
      '/consumer/promotions',
      promotion(variant.id),
    );
    expect(made.status).toBe(201);

    const cashier = await as(['sales']);
    expect((await cashier.get('/consumer/promotions/active/list')).status).toBe(
      200,
    );
    for (const path of [
      '/consumer/promotions',
      `/consumer/promotions/${made.body.id}`,
      `/consumer/promotions/${made.body.id}/sales`,
      '/consumer/promotions/options',
    ]) {
      expect((await cashier.get(path)).status).toBe(403);
    }
    expect(
      (await cashier.post('/consumer/promotions', promotion(variant.id)))
        .status,
    ).toBe(403);
    expect(
      (
        await cashier.patch(`/consumer/promotions/${made.body.id}`, {
          name: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (await cashier.delete(`/consumer/promotions/${made.body.id}`)).status,
    ).toBe(403);

    const viewer = await as(['sales', 'promotions.view']);
    expect((await viewer.get('/consumer/promotions')).body).toHaveLength(1);
    expect(
      (await viewer.get(`/consumer/promotions/${made.body.id}`)).status,
    ).toBe(200);
    expect(
      (await viewer.post('/consumer/promotions', promotion(variant.id))).status,
    ).toBe(403);

    const manager = await as(['sales', 'promotions.view', 'promotions.manage']);
    expect((await manager.get('/consumer/promotions/options')).status).toBe(
      200,
    );
    expect(
      (
        await manager.patch(`/consumer/promotions/${made.body.id}`, {
          name: 'Renamed',
        })
      ).status,
    ).toBe(200);
    expect(
      (await manager.delete(`/consumer/promotions/${made.body.id}`)).status,
    ).toBe(200);
  });

  it('[BE-PERM-131] {PromotionsService.choices} (happy-path) the Messaging pickers get id and name of every promotion with "View campaigns", without needing to see the promotions screen', async () => {
    await planWith(true);
    const variant = await w.stock({
      price: 100,
      batches: [{ qty: 50, cost: 10 }],
    });
    await api(app)
      .as(w.tenant.adminUser)
      .post(
        '/consumer/promotions',
        promotion(variant.id, { name: 'Eid offer' }),
      );
    const staff = await as(['campaigns.view']);
    const response = await staff.get('/consumer/promotions/choices');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      expect.objectContaining({ name: 'Eid offer', is_active: true }),
    ]);
    expect(Object.keys(response.body[0]).sort()).toEqual([
      'id',
      'is_active',
      'name',
    ]);
    expect(
      (await (await as(['sales'])).get('/consumer/promotions/choices')).status,
    ).toBe(403);
  });

  it('[BE-PERM-132] {PromotionsService.create} {PromotionsService.update} {PromotionsService.remove} (failure) a promotion that applies on the website (automatic, on every branch or on the Online branch) needs "Web offers" as well; others do not', async () => {
    await planWith(true);
    const variant = await w.stock({
      price: 100,
      batches: [{ qty: 50, cost: 10 }],
    });
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: cid(), is_online: true },
    });
    const manager = await as(['promotions.view', 'promotions.manage']);
    const merchandiser = await as([
      'promotions.view',
      'promotions.manage',
      'online_store.offers',
    ]);

    // not automatic: the counter only, never on the website
    const quiet = await manager.post(
      '/consumer/promotions',
      promotion(variant.id, { auto_apply: false }),
    );
    expect(quiet.status).toBe(201);
    // automatic, but only for the first (POS) branch
    const posOnly = await manager.post(
      '/consumer/promotions',
      promotion(variant.id, {
        auto_apply: true,
        branch_specific: true,
        branch_ids: [w.tenant.branches[0].id],
      }),
    );
    expect(posOnly.status).toBe(201);
    // automatic on every branch: it applies on the website
    const refused = await manager.post(
      '/consumer/promotions',
      promotion(variant.id, { auto_apply: true }),
    );
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      'A promotion that applies on the website needs the Web offers permission.',
    );
    // or chosen for the Online branch
    expect(
      (
        await manager.post(
          '/consumer/promotions',
          promotion(variant.id, {
            auto_apply: true,
            branch_specific: true,
            branch_ids: [online.id],
          }),
        )
      ).status,
    ).toBe(403);
    // turning a counter-only promotion into a web one is the same act
    expect(
      (
        await manager.patch(`/consumer/promotions/${quiet.body.id}`, {
          auto_apply: true,
        })
      ).status,
    ).toBe(403);
    const web = await merchandiser.post(
      '/consumer/promotions',
      promotion(variant.id, { auto_apply: true }),
    );
    expect(web.status).toBe(201);
    // changing or deleting a web promotion too
    expect(
      (
        await manager.patch(`/consumer/promotions/${web.body.id}`, {
          name: 'New name',
        })
      ).status,
    ).toBe(403);
    expect(
      (await manager.delete(`/consumer/promotions/${web.body.id}`)).status,
    ).toBe(403);
    expect(
      (
        await merchandiser.patch(`/consumer/promotions/${web.body.id}`, {
          name: 'New name',
        })
      ).status,
    ).toBe(200);
    expect(
      (await merchandiser.delete(`/consumer/promotions/${web.body.id}`)).status,
    ).toBe(200);
    // a person can still take a promotion off the website's reach only with the permission, since it was on it before
    expect(
      (
        await manager.patch(`/consumer/promotions/${posOnly.body.id}`, {
          name: 'POS offer',
        })
      ).status,
    ).toBe(200);
  });

  it('[BE-PERM-133] {PromotionsService.create} (regression) a shop without the Online Store manages its promotions with "Manage promotions" alone, automatic ones included', async () => {
    await planWith(false);
    const variant = await w.stock({
      price: 100,
      batches: [{ qty: 50, cost: 10 }],
    });
    const manager = await as(['promotions.view', 'promotions.manage']);
    expect(
      (
        await manager.post(
          '/consumer/promotions',
          promotion(variant.id, { auto_apply: true }),
        )
      ).status,
    ).toBe(201);
  });

  it('[BE-PERM-134] the default store roles hold the new keys they need: both order roles see and manage web orders and see their payments, and the manager edits promotions', async () => {
    await planWith(true);
    const roles = await db.role.findMany({
      where: {
        consumer_id: cid(),
        name: { in: ['Store Manager', 'Order Handler', 'Store Editor'] },
      },
      include: { permissions: { include: { permission: true } } },
    });
    const held = (name: string) =>
      roles
        .find((r) => r.name === name)!
        .permissions.map((p) => p.permission.action)
        .sort();
    for (const name of ['Store Manager', 'Order Handler']) {
      expect(held(name)).toEqual(
        expect.arrayContaining([
          'online_store.orders',
          'online_store.orders.view',
          'online_store.payments.view',
          'sales',
        ]),
      );
      expect(held(name)).not.toContain('online_store.payments.refund');
    }
    expect(held('Store Manager')).toEqual(
      expect.arrayContaining([
        'promotions.view',
        'promotions.manage',
        'online_store.offers',
      ]),
    );
    expect(held('Store Editor')).not.toContain('online_store.orders.view');
  });

  it('[BE-PERM-150] {STORE_ROLE_TEMPLATES} (decision) Order Handler keeps the general Sales permission: without it every call the Online Orders screen makes is refused, with it they all work (D-120)', async () => {
    await planWith(true);
    const template = (
      await import('../../src/store/store-roles')
    ).STORE_ROLE_TEMPLATES.find((t) => t.name === 'Order Handler')!;
    expect(template.actions).toContain('sales');
    const order = await onlineOrder(true);
    const withoutSales = await as(
      template.actions.filter((a) => a !== 'sales'),
    );
    const withSales = await as([...template.actions]);
    const calls: Array<[string, string, object?]> = [
      ['get', '/consumer/sales/online-orders/list'],
      ['get', '/consumer/sales/online-orders/stats'],
      ['get', `/consumer/sales/online-orders/${order.id}/cancel-preview`],
      [
        'patch',
        `/consumer/sales/online-orders/${order.id}/status`,
        { status: 'CONFIRMED' },
      ],
      ['get', '/consumer/delivery-partners'],
    ];
    for (const [method, url, body] of calls) {
      const refused = await (
        withoutSales as never as Record<
          string,
          (u: string, b?: object) => Promise<{ status: number }>
        >
      )[method](url, body);
      expect([method, url, refused.status]).toEqual([method, url, 403]);
      const allowed = await (
        withSales as never as Record<
          string,
          (u: string, b?: object) => Promise<{ status: number }>
        >
      )[method](url, body);
      expect([method, url, allowed.status < 400]).toEqual([method, url, true]);
    }
  });
});
