import { NestExpressApplication } from '@nestjs/platform-express';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { createTenant, seedPermissionCatalog } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

type Tenant = Awaited<ReturnType<typeof createTenant>>;

describe('blocked phone numbers of the web checkout (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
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
    await resetDb();
    await seedPermissionCatalog(db);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  async function shop() {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const permissions = await db.permission.findMany({
      where: { action: { startsWith: 'online_store.' } },
    });
    n += 1;
    const plan = await db.plan.create({
      data: {
        name: `Blocked plan ${n}`,
        price: 10,
        permissions: {
          create: permissions.map((p) => ({ permission_id: p.id })),
        },
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    return tenant;
  }
  const session = async (tenant: Tenant, permissions: string[]) =>
    api(app).as(await tenant.user(permissions as never[]));

  it('[BE-SBLK-001] {StoreBlockedPhonesService.add} {StoreBlockedPhonesService.list} (happy-path) a number is kept as 01XXXXXXXXX however it is typed, newest first, with an audit entry', async () => {
    const tenant = await shop();
    const staff = await session(tenant, [
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const first = await staff.post('/consumer/store/blocked-phones', {
      phone: '+8801712000001',
      reason: ' prank orders ',
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      phone: '01712000001',
      reason: 'prank orders',
    });
    await staff.post('/consumer/store/blocked-phones', {
      phone: '01712000002',
    });
    const list = await staff.get('/consumer/store/blocked-phones');
    expect(list.status).toBe(200);
    expect(list.body.map((row: { phone: string }) => row.phone)).toEqual([
      '01712000002',
      '01712000001',
    ]);
    expect(
      await db.storeAuditLog.count({
        where: {
          consumer_id: tenant.consumer.id,
          action: 'blocked_phone.added',
        },
      }),
    ).toBe(2);
  });

  it('[BE-SBLK-002] {StoreBlockedPhonesService.add} (failure) a number that is not a Bangladesh mobile and one already blocked are refused', async () => {
    const tenant = await shop();
    const staff = await session(tenant, [
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const bad = await staff.post('/consumer/store/blocked-phones', {
      phone: '12345',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/Bangladesh mobile/);
    await staff.post('/consumer/store/blocked-phones', {
      phone: '01712000001',
    });
    const dup = await staff.post('/consumer/store/blocked-phones', {
      phone: '8801712000001',
    });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toBe('That number is already blocked.');
  });

  it('[BE-SBLK-003] {StoreBlockedPhonesService.remove} (happy-path) a number can be unblocked', async () => {
    const tenant = await shop();
    const staff = await session(tenant, [
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const added = await staff.post('/consumer/store/blocked-phones', {
      phone: '01712000001',
    });
    const removed = await staff.delete(
      `/consumer/store/blocked-phones/${added.body.id}`,
    );
    expect(removed.status).toBe(200);
    expect((await staff.get('/consumer/store/blocked-phones')).body).toEqual(
      [],
    );
  });

  it('[BE-SBLK-004] {StoreBlockedPhonesService.remove} (failure) (cross-tenant) another shop’s entry and a missing one are 404, and the other shop keeps its number', async () => {
    const mine = await shop();
    const theirs = await shop();
    const mineStaff = await session(mine, [
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const theirStaff = await session(theirs, [
      'online_store.orders',
      'online_store.orders.view',
    ]);
    const theirRow = await theirStaff.post('/consumer/store/blocked-phones', {
      phone: '01712000009',
    });
    for (const id of [theirRow.body.id, 999999]) {
      const response = await mineStaff.delete(
        `/consumer/store/blocked-phones/${id}`,
      );
      expect(response.status).toBe(404);
    }
    expect(
      (await theirStaff.get('/consumer/store/blocked-phones')).body,
    ).toHaveLength(1);
    expect(
      (await mineStaff.get('/consumer/store/blocked-phones')).body,
    ).toEqual([]);
  });

  it('[BE-SBLK-005] the routes need the feature and the orders permission', async () => {
    const tenant = await shop();
    const viewer = await session(tenant, ['online_store.view']);
    expect((await viewer.get('/consumer/store/blocked-phones')).status).toBe(
      403,
    );
    expect(
      (
        await viewer.post('/consumer/store/blocked-phones', {
          phone: '01712000001',
        })
      ).status,
    ).toBe(403);
    const owner = await session(tenant, ['online_store.orders']);
    n += 1;
    const plain = await db.plan.create({
      data: { name: `Plain plan ${n}`, price: 1 },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plain.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const response = await owner.get('/consumer/store/blocked-phones');
    expect(response.status).toBe(403);
  });
});
