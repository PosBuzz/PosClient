import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { PlanService } from '../../src/admin/plan/services/plan.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { BranchService } from '../../src/consumer/branch/services/branch.service';
import { ConfigService } from '../../src/config/config.service';
import { signStoreHost } from '../../src/store/store-host';
import {
  STORE_VERSIONS_KEPT,
  StoreService,
} from '../../src/store/store.service';
import { StorePublicService } from '../../src/store/store-public.service';
import {
  createAdmin,
  createStockedVariant,
  createTenant,
  seedPermissionCatalog,
  Tenant,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const STORE_PERMISSIONS = [
  'online_store.view',
  'online_store.settings',
  'online_store.publish',
];

describe('online store foundation (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
  let plans: PlanService;
  let store: StoreService;
  let publicStore: StorePublicService;
  let branches: BranchService;
  let secret: string;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    consumers = get(ConsumerService);
    plans = get(PlanService);
    store = get(StoreService);
    publicStore = get(StorePublicService);
    branches = get(BranchService);
    secret = get(ConfigService).storeInternalSecret;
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

  const clearCache = () =>
    context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();

  /** Moves the shop to a plan that has the Online Store (through the real plan-change path) */
  async function enableStore(
    tenant: Tenant,
    features: string[] = ['online_store'],
  ) {
    const permissions = await db.permission.findMany({
      where: {
        OR: [
          { action: { startsWith: 'online_store.' } },
          { action: { in: ['branches', 'sales', 'users'] } },
        ],
      },
    });
    n += 1;
    const plan = await db.plan.create({
      data: {
        name: `Store plan ${n}`,
        price: 10,
        permissions: {
          create: permissions.map((p) => ({ permission_id: p.id })),
        },
        features: { create: features.map((feature_key) => ({ feature_key })) },
      },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    await clearCache();
    return plan;
  }
  async function disableStore(tenant: Tenant) {
    n += 1;
    const plan = await db.plan.create({
      data: { name: `Plain plan ${n}`, price: 1 },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    await clearCache();
  }
  const shopWithStore = async (
    opts: Parameters<typeof createTenant>[1] = {},
  ) => {
    const tenant = await createTenant(db, { maxBranches: 2, ...opts });
    const plan = await enableStore(tenant);
    return { tenant, plan };
  };
  const session = async (tenant: Tenant, permissions = STORE_PERMISSIONS) =>
    api(app).as(await tenant.user(permissions as never[]));
  const storeRow = (consumerId: number) =>
    db.store.findUniqueOrThrow({ where: { consumer_id: consumerId } });
  const onlineBranch = (consumerId: number) =>
    db.branch.findFirstOrThrow({
      where: { consumer_id: consumerId, is_online: true },
    });

  // ------------------------------------------------------------ provisioning

  it('[BE-STORE-100] {StoreService.ensureStore} (happy-path) turning the feature on creates the store, its free address, the Online branch, a first draft, delivery settings and Cash on delivery', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const created = await storeRow(id);
    expect(created).toMatchObject({
      status: 'DRAFT',
      currency: 'BDT',
      published_version_id: null,
      suspended_reason: null,
    });
    const domains = await db.storeDomain.findMany({
      where: { consumer_id: id },
    });
    expect(domains).toEqual([
      expect.objectContaining({
        hostname: `${tenant.consumer.subdomain}.localhost`,
        kind: 'SUBDOMAIN',
        is_primary: true,
        status: 'LIVE',
      }),
    ]);
    const branch = await onlineBranch(id);
    expect(branch).toMatchObject({
      name: 'Online',
      is_main: false,
      is_online: true,
    });
    // the Admin user can see it, like any new branch
    expect(
      await db.userBranch.count({
        where: { branch_id: branch.id, user_id: tenant.adminUser.id },
      }),
    ).toBe(1);
    const draft = await db.storefrontVersion.findMany({
      where: { consumer_id: id },
    });
    expect(draft).toHaveLength(1);
    expect(draft[0]).toMatchObject({ status: 'DRAFT', published_at: null });
    expect((draft[0].data as { site: { name: string } }).site.name).toBe(
      tenant.consumer.company_name,
    );
    expect(
      await db.storeDeliverySetting.findUnique({ where: { consumer_id: id } }),
    ).toMatchObject({
      free_over: null,
      few_left_threshold: 5,
      hold_expiry_hours: 48,
    });
    expect(
      await db.storePaymentMethod.findMany({ where: { consumer_id: id } }),
    ).toEqual([expect.objectContaining({ method: 'COD', enabled: true })]);
    const audit = await db.storeAuditLog.findMany({
      where: { consumer_id: id },
      orderBy: { id: 'asc' },
    });
    expect(audit.map((row) => row.action)).toEqual([
      'online_branch.created',
      'store.created',
      'roles.defaults_created',
    ]);
  });

  it('[BE-STORE-101] {StoreService.ensureStore} (happy-path) calling it again, or five times at once, changes nothing', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const first = await storeRow(id);
    await Promise.all(Array.from({ length: 5 }, () => store.ensureStore(id)));
    expect(await storeRow(id)).toEqual(first);
    expect(await db.storeDomain.count({ where: { consumer_id: id } })).toBe(1);
    expect(
      await db.branch.count({ where: { consumer_id: id, is_online: true } }),
    ).toBe(1);
    expect(
      await db.storefrontVersion.count({ where: { consumer_id: id } }),
    ).toBe(1);
    // branch, store and the default roles
    expect(await db.storeAuditLog.count({ where: { consumer_id: id } })).toBe(
      3,
    );
  });

  it('[BE-STORE-102] {StoreService.ensureStore} (failure) a shop that does not exist or was deleted gets no store', async () => {
    await expect(store.ensureStore(987654)).rejects.toThrow('Shop not found.');
    const tenant = await createTenant(db);
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { deleted_at: new Date() },
    });
    await expect(store.ensureStore(tenant.consumer.id)).rejects.toThrow(
      'Shop not found.',
    );
    expect(await db.store.count()).toBe(0);
    expect(await db.branch.count({ where: { is_online: true } })).toBe(0);
  });

  it('[BE-STORE-103] a shop without the feature gets no store, no address and no Online branch from a plan change', async () => {
    const tenant = await createTenant(db);
    await disableStore(tenant);
    expect(await db.store.count()).toBe(0);
    expect(await db.storeDomain.count()).toBe(0);
    expect(await db.branch.count({ where: { is_online: true } })).toBe(0);
  });

  it('[BE-STORE-104] the feature turned on by a plan edit or by a super-admin override creates the store too', async () => {
    const viaPlan = await createTenant(db);
    const plain = await db.plan.create({ data: { name: 'Plain', price: 1 } });
    await consumers.update(viaPlan.consumer.id, { plan_id: plain.id });
    expect(
      await db.store.count({ where: { consumer_id: viaPlan.consumer.id } }),
    ).toBe(0);
    await plans.update(plain.id, { features: [{ key: 'online_store' }] });
    expect(
      await db.store.count({ where: { consumer_id: viaPlan.consumer.id } }),
    ).toBe(1);

    const viaOverride = await createTenant(db);
    const admin = await createAdmin(db);
    const response = await api(app)
      .asAdmin(admin)
      .put(
        `/admin/consumers/${viaOverride.consumer.id}/feature-overrides/online_store`,
        {
          enabled: true,
          reason: 'Trial',
        },
      );
    expect(response.status).toBe(200);
    expect(
      await db.store.count({ where: { consumer_id: viaOverride.consumer.id } }),
    ).toBe(1);
    expect((await onlineBranch(viaOverride.consumer.id)).name).toBe('Online');
  });

  it('[BE-STORE-105] the Online branch takes a free name and never the main branch; a shop that already has a branch called Online gets Online Store', async () => {
    const tenant = await createTenant(db, { maxBranches: 3 });
    await db.branch.create({
      data: { consumer_id: tenant.consumer.id, name: 'Online' },
    });
    await enableStore(tenant);
    const branch = await onlineBranch(tenant.consumer.id);
    expect(branch.name).toBe('Online Store');
    expect(branch.is_main).toBe(false);
    expect(
      (
        await db.branch.findMany({
          where: { consumer_id: tenant.consumer.id, is_main: true },
        })
      ).map((b) => b.name),
    ).toEqual(['Branch 1']);
  });

  it('[BE-STORE-106] two shops get their own store, address and Online branch', async () => {
    const a = await shopWithStore();
    const b = await shopWithStore();
    const hosts = await db.storeDomain.findMany({ orderBy: { id: 'asc' } });
    expect(hosts.map((h) => [h.consumer_id, h.hostname])).toEqual([
      [a.tenant.consumer.id, `${a.tenant.consumer.subdomain}.localhost`],
      [b.tenant.consumer.id, `${b.tenant.consumer.subdomain}.localhost`],
    ]);
    expect((await onlineBranch(a.tenant.consumer.id)).id).not.toBe(
      (await onlineBranch(b.tenant.consumer.id)).id,
    );
  });

  it('[BE-STORE-107] a free address another shop already holds is skipped without failing the plan change', async () => {
    const holder = await createTenant(db);
    const taken = await createTenant(db);
    await db.store.create({ data: { consumer_id: holder.consumer.id } });
    await db.storeDomain.create({
      data: {
        consumer_id: holder.consumer.id,
        hostname: `${taken.consumer.subdomain}.localhost`,
        kind: 'SUBDOMAIN',
        is_primary: true,
        status: 'LIVE',
      },
    });
    await enableStore(taken);
    expect(
      await db.store.count({ where: { consumer_id: taken.consumer.id } }),
    ).toBe(1);
    expect(
      await db.storeDomain.count({ where: { consumer_id: taken.consumer.id } }),
    ).toBe(0);
  });

  // ---------------------------------------------------------------- branches

  it('[BE-STORE-110] {BranchService.create} (happy-path) the Online branch does not count against the plan branch limit', async () => {
    // max_branch 2: Branch 1 plus one more are allowed; Online is extra
    const { tenant } = await shopWithStore();
    expect(
      await db.branch.count({ where: { consumer_id: tenant.consumer.id } }),
    ).toBe(2);
    await branches.create({ name: 'Second' }, tenant.consumer.id);
    expect(
      await db.branch.count({ where: { consumer_id: tenant.consumer.id } }),
    ).toBe(3);
    await expect(
      branches.create({ name: 'Third' }, tenant.consumer.id),
    ).rejects.toThrow(
      'Branch limit reached. This account can create up to 2 branches.',
    );
  });

  it('[BE-STORE-111] {BranchService.remove} {BranchService.setMainBranch} {BranchService.update} (failure) the Online branch cannot be deleted or made the main branch, but can be renamed', async () => {
    const { tenant } = await shopWithStore();
    const online = await onlineBranch(tenant.consumer.id);
    await expect(
      branches.remove(online.id, tenant.consumer.id),
    ).rejects.toThrow(
      'The online store branch cannot be deleted. Choose another branch for the online store first.',
    );
    await expect(
      branches.setMainBranch(online.id, tenant.consumer.id),
    ).rejects.toThrow('The online store branch cannot be the main branch.');
    await expect(
      branches.update(online.id, { is_main: true }, tenant.consumer.id),
    ).rejects.toThrow('The online store branch cannot be the main branch.');
    await branches.update(online.id, { name: 'Web shop' }, tenant.consumer.id);
    expect((await onlineBranch(tenant.consumer.id)).name).toBe('Web shop');
    expect(
      (
        await db.branch.findUniqueOrThrow({
          where: { id: tenant.branches[0].id },
        })
      ).is_main,
    ).toBe(true);
  });

  // ------------------------------------------------------------ turning off

  it('[BE-STORE-120] turning the feature off suspends a live store and keeps everything; turning it back on resumes it', async () => {
    const { tenant, plan } = await shopWithStore();
    const id = tenant.consumer.id;
    const owner = await session(tenant);
    expect((await owner.post('/consumer/store/publish')).status).toBe(201);
    await disableStore(tenant);
    expect(await storeRow(id)).toMatchObject({
      status: 'SUSPENDED',
      suspended_reason: 'PLAN',
    });
    expect(await db.storeDomain.count({ where: { consumer_id: id } })).toBe(1);
    expect((await onlineBranch(id)).name).toBe('Online');
    expect(
      await db.storefrontVersion.count({ where: { consumer_id: id } }),
    ).toBe(2);

    await consumers.update(id, { plan_id: plan.id });
    await clearCache();
    const resumed = await storeRow(id);
    expect(resumed).toMatchObject({ status: 'LIVE', suspended_reason: null });
    expect(resumed.published_version_id).not.toBeNull();
    const actions = (
      await db.storeAuditLog.findMany({
        where: { consumer_id: id },
        orderBy: { id: 'asc' },
      })
    ).map((r) => r.action);
    expect(actions).toEqual([
      'online_branch.created',
      'store.created',
      'roles.defaults_created',
      'store.published',
      'store.suspended',
      'roles.feature_off',
      'store.resumed',
      'roles.defaults_restored',
    ]);
  });

  it('[BE-STORE-121] a store that was never published stays a draft when the feature goes away and comes back', async () => {
    const { tenant, plan } = await shopWithStore();
    await disableStore(tenant);
    expect((await storeRow(tenant.consumer.id)).status).toBe('DRAFT');
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    expect((await storeRow(tenant.consumer.id)).status).toBe('DRAFT');
  });

  it('[BE-STORE-122] a store suspended by a super-admin is not resumed by a plan change', async () => {
    const { tenant, plan } = await shopWithStore();
    await db.store.update({
      where: { consumer_id: tenant.consumer.id },
      data: { status: 'SUSPENDED', suspended_reason: 'ADMIN' },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    expect(await storeRow(tenant.consumer.id)).toMatchObject({
      status: 'SUSPENDED',
      suspended_reason: 'ADMIN',
    });
  });

  // ----------------------------------------------------- settings over HTTP

  it('[BE-STORE-130] {StoreService.getSettings} (happy-path) GET /consumer/store/settings shows the store, address, Online branch, delivery and payment methods', async () => {
    const { tenant } = await shopWithStore();
    const response = await (
      await session(tenant)
    ).get('/consumer/store/settings');
    expect(response.status).toBe(200);
    const branch = await onlineBranch(tenant.consumer.id);
    expect(response.body).toEqual({
      store: expect.objectContaining({
        status: 'DRAFT',
        currency: 'BDT',
        suspended_reason: null,
        published_version_id: null,
        published_at: null,
        draft_version_id: expect.any(Number),
      }),
      online_branch: { id: branch.id, name: 'Online' },
      branches: expect.arrayContaining([
        expect.objectContaining({ id: branch.id, is_online: true }),
      ]),
      domains: [
        expect.objectContaining({
          hostname: `${tenant.consumer.subdomain}.localhost`,
          kind: 'SUBDOMAIN',
          is_primary: true,
          status: 'LIVE',
        }),
      ],
      delivery: {
        inside_dhaka: 80,
        outside_dhaka: 130,
        free_over: null,
        free_over_scope: 'ALL',
        few_left_threshold: 5,
        hold_expiry_hours: 48,
      },
      payment_methods: [{ method: 'COD', enabled: true, instructions: null }],
    });
  });

  it('[BE-STORE-131] a shop that got the feature before this release gets its store on the first visit to the screen', async () => {
    const tenant = await createTenant(db);
    const permissions = await db.permission.findMany({
      where: {
        OR: [
          { action: { startsWith: 'online_store.' } },
          { PlanPermission: { some: { plan_id: tenant.plan.id } } },
        ],
      },
    });
    const plan = await db.plan.create({
      data: {
        name: 'Old store plan',
        price: 1,
        permissions: {
          create: permissions.map((p) => ({ permission_id: p.id })),
        },
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    // set the plan without going through the plan-change code, as a database from before the release would have it
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { plan_id: plan.id },
    });
    await clearCache();
    expect(await db.store.count()).toBe(0);
    const response = await (
      await session(tenant)
    ).get('/consumer/store/settings');
    expect(response.status).toBe(200);
    expect(await db.store.count()).toBe(1);
  });

  it('[BE-STORE-132] the routes need the feature and the right permission: no feature 403 plan message, no permission 403, signed out 401', async () => {
    const { tenant } = await shopWithStore();
    const viewer = await session(tenant, ['online_store.view']);
    expect((await viewer.get('/consumer/store/settings')).status).toBe(200);
    for (const [method, path, body] of [
      ['patch', '/consumer/store/settings', { inside_dhaka: 70 }],
      ['post', '/consumer/store/publish', undefined],
      ['post', '/consumer/store/unpublish', undefined],
      [
        'put',
        '/consumer/store/online-branch',
        { branch_id: tenant.branches[0].id },
      ],
    ] as const) {
      const denied = await viewer[method](path, body);
      expect(denied.status).toBe(403);
      expect(denied.body).toMatchObject({
        statusCode: 403,
        message: 'Forbidden resource',
      });
    }
    expect(
      (await api(app).anonymous().get('/consumer/store/settings')).status,
    ).toBe(401);

    const owner = await session(tenant);
    await disableStore(tenant);
    const noFeature = await owner.get('/consumer/store/settings');
    expect(noFeature.status).toBe(403);
    expect(noFeature.body).toEqual({
      statusCode: 403,
      message: "Your plan doesn't include Online Store.",
      error: 'Forbidden',
    });
  });

  it('[BE-STORE-136] {StoreService.getSettings} (failure) a shop that was deleted has no settings to show', async () => {
    const { tenant } = await shopWithStore();
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { deleted_at: new Date() },
    });
    await expect(store.getSettings(tenant.consumer.id)).rejects.toThrow(
      'Shop not found.',
    );
  });

  it('[BE-STORE-133] {StoreService.updateSettings} (happy-path) PATCH changes delivery fees, free-over, Cash on delivery and the Online branch name, and writes one audit entry with what changed', async () => {
    const { tenant } = await shopWithStore();
    const owner = await session(tenant);
    const response = await owner.patch('/consumer/store/settings', {
      inside_dhaka: 60.5,
      outside_dhaka: 120,
      free_over: 2500,
      free_over_scope: 'INSIDE_DHAKA',
      few_left_threshold: 3,
      hold_expiry_hours: 24,
      cod_enabled: false,
      cod_instructions: 'Pay the rider in cash.',
      online_branch_name: 'Web warehouse',
    });
    expect(response.status).toBe(200);
    expect(response.body.delivery).toEqual({
      inside_dhaka: 60.5,
      outside_dhaka: 120,
      free_over: 2500,
      free_over_scope: 'INSIDE_DHAKA',
      few_left_threshold: 3,
      hold_expiry_hours: 24,
    });
    expect(response.body.payment_methods).toEqual([
      { method: 'COD', enabled: false, instructions: 'Pay the rider in cash.' },
    ]);
    expect(response.body.online_branch.name).toBe('Web warehouse');
    const audit = await db.storeAuditLog.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id, action: 'settings.updated' },
    });
    expect(audit.user_id).not.toBeNull();
    expect(audit.diff).toEqual({
      inside_dhaka: [80, 60.5],
      outside_dhaka: [130, 120],
      free_over: [null, 2500],
      free_over_scope: ['ALL', 'INSIDE_DHAKA'],
      few_left_threshold: [5, 3],
      hold_expiry_hours: [48, 24],
      cod_enabled: [true, false],
      cod_instructions: [null, 'Pay the rider in cash.'],
      online_branch_name: ['Online', 'Web warehouse'],
    });
    // switching free-over off again, and an unchanged value writes no new entry
    const again = await owner.patch('/consumer/store/settings', {
      free_over: null,
      inside_dhaka: 60.5,
    });
    expect(again.body.delivery.free_over).toBeNull();
    const entries = await db.storeAuditLog.findMany({
      where: { consumer_id: tenant.consumer.id, action: 'settings.updated' },
    });
    expect(entries).toHaveLength(2);
    expect(entries[1].diff).toEqual({ free_over: [2500, null] });
    const noop = await owner.patch('/consumer/store/settings', {});
    expect(noop.status).toBe(200);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: tenant.consumer.id, action: 'settings.updated' },
      }),
    ).toBe(2);
  });

  it.each([
    ['a negative fee', { inside_dhaka: -1 }],
    ['a fee with three decimals', { outside_dhaka: 10.123 }],
    ['text for a fee', { inside_dhaka: 'free' }],
    ['an unknown free-over scope', { free_over_scope: 'MARS' }],
    ['a fractional threshold', { few_left_threshold: 2.5 }],
    ['a hold limit of zero hours', { hold_expiry_hours: 0 }],
    ['a hold limit above 720 hours', { hold_expiry_hours: 721 }],
    ['a fractional hold limit', { hold_expiry_hours: 1.5 }],
    ['an empty branch name', { online_branch_name: '' }],
    ['a branch name that is too long', { online_branch_name: 'x'.repeat(81) }],
    ['instructions that are too long', { cod_instructions: 'x'.repeat(501) }],
  ])(
    '[BE-STORE-134] {StoreService.updateSettings} (failure) %s is a 400 with one readable message',
    async (_name, body) => {
      const { tenant } = await shopWithStore();
      const response = await (
        await session(tenant)
      ).patch('/consumer/store/settings', body);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        statusCode: 400,
        message: expect.any(String),
        error: 'Bad Request',
        errors: expect.any(Array),
      });
      expect(response.body.message).toMatch(/^[A-Z]/);
      expect(JSON.stringify(response.body)).not.toMatch(
        /Prisma|invocation|inside_dhaka_/,
      );
    },
  );

  it('[BE-STORE-135] {StoreService.updateSettings} (failure) a name another branch already has, or blank spaces, is refused and nothing changes', async () => {
    const { tenant } = await shopWithStore();
    const owner = await session(tenant);
    const clash = await owner.patch('/consumer/store/settings', {
      online_branch_name: 'Branch 1',
      inside_dhaka: 10,
    });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toBe('Another branch already has this name.');
    const blank = await owner.patch('/consumer/store/settings', {
      online_branch_name: '   ',
    });
    expect(blank.status).toBe(400);
    expect(blank.body.message).toBe('The branch name cannot be empty.');
    const settings = await owner.get('/consumer/store/settings');
    expect(settings.body.delivery.inside_dhaka).toBe(80);
    expect(settings.body.online_branch.name).toBe('Online');
  });

  // ------------------------------------------------------- publish / unpublish

  it('[BE-STORE-140] {StoreService.publish} {StoreService.unpublish} (happy-path) publishing puts a copy of the draft live; the draft stays editable; unpublishing takes it offline', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const owner = await session(tenant);
    const published = await owner.post('/consumer/store/publish');
    expect(published.status).toBe(201);
    expect(published.body.store).toMatchObject({
      status: 'LIVE',
      published_at: expect.any(String),
    });
    const live = await db.storefrontVersion.findFirstOrThrow({
      where: { consumer_id: id, status: 'PUBLISHED' },
    });
    expect(published.body.store.published_version_id).toBe(live.id);
    expect(live.created_by).not.toBeNull();
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'DRAFT' },
      }),
    ).toBe(1);

    const again = await owner.post('/consumer/store/publish');
    expect(again.status).toBe(201);
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'PUBLISHED' },
      }),
    ).toBe(1);
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'ARCHIVED' },
      }),
    ).toBe(1);

    const offline = await owner.post('/consumer/store/unpublish');
    expect(offline.status).toBe(201);
    expect(offline.body.store).toMatchObject({
      status: 'DRAFT',
      published_version_id: null,
      published_at: null,
    });
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'PUBLISHED' },
      }),
    ).toBe(0);
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'ARCHIVED' },
      }),
    ).toBe(2);
  });

  it('[BE-STORE-141] {StoreService.publish} (happy-path) only the last 20 published versions are kept, and never the live one', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    for (let i = 0; i < STORE_VERSIONS_KEPT + 4; i += 1) {
      await store.publish(id, { userId: tenant.adminUser.id });
    }
    const rows = await db.storefrontVersion.findMany({
      where: { consumer_id: id, status: { not: 'DRAFT' } },
      orderBy: { id: 'asc' },
    });
    expect(rows).toHaveLength(STORE_VERSIONS_KEPT);
    expect(rows.filter((r) => r.status === 'PUBLISHED')).toHaveLength(1);
    const current = await storeRow(id);
    expect(current.published_version_id).toBe(rows[rows.length - 1].id);
  });

  it('[BE-STORE-142] {StoreService.publish} (happy-path) two publishes at once leave one live version', async () => {
    const { tenant } = await shopWithStore();
    await Promise.all([
      store.publish(tenant.consumer.id),
      store.publish(tenant.consumer.id),
      store.publish(tenant.consumer.id),
    ]);
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: tenant.consumer.id, status: 'PUBLISHED' },
      }),
    ).toBe(1);
    expect((await storeRow(tenant.consumer.id)).status).toBe('LIVE');
  });

  it('[BE-STORE-143] {StoreService.publish} (failure) a suspended store cannot be published, and a draft that is not valid is refused in plain words', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const owner = await session(tenant);
    await db.storefrontVersion.updateMany({
      where: { consumer_id: id, status: 'DRAFT' },
      data: { data: { schema_version: 1, site: {} } },
    });
    const invalid = await owner.post('/consumer/store/publish');
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toBe(
      'The site content is not valid: Site name is required.',
    );
    expect((await storeRow(id)).status).toBe('DRAFT');

    await db.store.update({
      where: { consumer_id: id },
      data: { status: 'SUSPENDED', suspended_reason: 'ADMIN' },
    });
    const suspended = await owner.post('/consumer/store/publish');
    expect(suspended.status).toBe(409);
    expect(suspended.body.message).toBe(
      'The online store is suspended, so it cannot be published.',
    );
    expect(
      await db.storefrontVersion.count({
        where: { consumer_id: id, status: 'PUBLISHED' },
      }),
    ).toBe(0);
  });

  it('[BE-STORE-144] {StoreService.unpublish} (failure) a store that is not live cannot be unpublished', async () => {
    const { tenant } = await shopWithStore();
    const response = await (
      await session(tenant)
    ).post('/consumer/store/unpublish');
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      statusCode: 409,
      message: 'The online store is not live.',
      error: 'Conflict',
    });
  });

  // --------------------------------------------------------- online branch

  it('[BE-STORE-150] {StoreService.chooseOnlineBranch} (happy-path) pointing the store at another branch moves the flag and removes the unused Online branch', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const warehouse = await db.branch.create({
      data: { consumer_id: id, name: 'Warehouse', is_warehouse: true },
    });
    const oldOnline = await onlineBranch(id);
    const response = await (
      await session(tenant)
    ).put('/consumer/store/online-branch', { branch_id: warehouse.id });
    expect(response.status).toBe(200);
    expect(response.body.online_branch).toEqual({
      id: warehouse.id,
      name: 'Warehouse',
    });
    expect(
      await db.branch.findUnique({ where: { id: oldOnline.id } }),
    ).toBeNull();
    expect(
      await db.branch.count({ where: { consumer_id: id, is_online: true } }),
    ).toBe(1);
    const audit = await db.storeAuditLog.findFirstOrThrow({
      where: { consumer_id: id, action: 'online_branch.changed' },
    });
    expect(audit.diff).toEqual({
      from: oldOnline.id,
      to: warehouse.id,
      previous_removed: true,
    });
  });

  it('[BE-STORE-151] {StoreService.chooseOnlineBranch} (happy-path) an Online branch that was used stays as an ordinary branch; choosing the current one changes nothing', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const oldOnline = await onlineBranch(id);
    await createStockedVariant(
      db,
      { ...tenant, branches: [oldOnline] },
      { price: 10, batches: [{ qty: 5, cost: 4 }] },
    );
    const warehouse = await db.branch.create({
      data: { consumer_id: id, name: 'Warehouse' },
    });
    await store.chooseOnlineBranch(id, warehouse.id);
    expect(
      await db.branch.findUniqueOrThrow({ where: { id: oldOnline.id } }),
    ).toMatchObject({ is_online: false });
    expect((await onlineBranch(id)).id).toBe(warehouse.id);
    const before = await db.storeAuditLog.count({ where: { consumer_id: id } });
    await store.chooseOnlineBranch(id, warehouse.id);
    expect(await db.storeAuditLog.count({ where: { consumer_id: id } })).toBe(
      before,
    );
  });

  it('[BE-STORE-152] {StoreService.chooseOnlineBranch} (failure) the main branch, another shop’s branch and a missing branch are refused', async () => {
    const { tenant } = await shopWithStore();
    const other = await createTenant(db);
    const owner = await session(tenant);
    const main = await owner.put('/consumer/store/online-branch', {
      branch_id: tenant.branches[0].id,
    });
    expect(main.status).toBe(400);
    expect(main.body.message).toBe(
      'The main branch cannot be the online store branch. Transfer stock to the online branch instead.',
    );
    const foreign = await owner.put('/consumer/store/online-branch', {
      branch_id: other.branches[0].id,
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.message).toBe('Branch not found.');
    const missing = await owner.put('/consumer/store/online-branch', {
      branch_id: 999999,
    });
    expect(missing.status).toBe(404);
    const bad = await owner.put('/consumer/store/online-branch', {
      branch_id: 'x',
    });
    expect(bad.status).toBe(400);
    expect((await onlineBranch(tenant.consumer.id)).name).toBe('Online');
  });

  it('[BE-STORE-153] {StoreService.chooseOnlineBranch} (failure) it is refused while web orders still hold stock in the current Online branch', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const online = await onlineBranch(id);
    const warehouse = await db.branch.create({
      data: { consumer_id: id, name: 'Warehouse' },
    });
    const sale = await db.sale.create({
      data: {
        sale_number: 'W-1',
        consumer_id: id,
        branch_id: online.id,
        subtotal: 100,
        total_amount: 100,
        payment_status: 'due',
        is_online_order: true,
        online_order_status: 'CONFIRMED',
        stock_mode: 'HOLD_THEN_DEDUCT',
        stock_state: 'HELD',
        // Confirmed, so it counts as a sale from here (INV-22)
        confirmed_at: new Date('2026-03-14T10:00:00Z'),
        revenue_periods: {
          create: {
            consumer_id: id,
            confirmed_at: new Date('2026-03-14T10:00:00Z'),
          },
        },
      },
    });
    const refused = await (
      await session(tenant)
    ).put('/consumer/store/online-branch', { branch_id: warehouse.id });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe(
      'Finish or cancel the open web orders before changing the online branch.',
    );
    // once the order is out for delivery its stock has left, so the change is allowed
    await db.sale.update({
      where: { id: sale.id },
      data: { online_order_status: 'OUT_FOR_DELIVERY', stock_state: 'OUT' },
    });
    const allowed = await (
      await session(tenant)
    ).put('/consumer/store/online-branch', { branch_id: warehouse.id });
    expect(allowed.status).toBe(200);
  });

  // ----------------------------------------------------------- sale columns

  it('[BE-STORE-160] every sale before the web store, and every new POS sale, keeps stock_mode LEGACY_DEDUCTED; only an online order may hold stock', async () => {
    const tenant = await createTenant(db);
    // A held order belongs on the Online branch (INV-21)
    await db.branch.update({
      where: { id: tenant.branches[0].id },
      data: { is_online: true },
    });
    const base = {
      consumer_id: tenant.consumer.id,
      branch_id: tenant.branches[0].id,
      subtotal: 10,
      total_amount: 10,
    };
    const pos = await db.sale.create({
      data: { ...base, sale_number: 'S-1', payment_status: 'due' },
    });
    expect(pos.stock_mode).toBe('LEGACY_DEDUCTED');
    const legacyOnline = await db.sale.create({
      data: {
        ...base,
        sale_number: 'S-2',
        payment_status: 'due',
        is_online_order: true,
      },
    });
    expect(legacyOnline.stock_mode).toBe('LEGACY_DEDUCTED');
    await expect(
      db.sale.update({
        where: { id: pos.id },
        data: { stock_mode: 'HOLD_THEN_DEDUCT' },
      }),
    ).rejects.toThrow(/sales_hold_only_online/);
    const held = await db.sale.update({
      where: { id: legacyOnline.id },
      data: { stock_mode: 'HOLD_THEN_DEDUCT', stock_state: 'HELD' },
    });
    expect(held.stock_mode).toBe('HOLD_THEN_DEDUCT');
  });

  it('[BE-STORE-161] the database refuses what the invariants forbid: an upper-case or malformed host, a second primary host, a second Online branch, a second draft or live version, a bad slug', async () => {
    const { tenant } = await shopWithStore();
    const id = tenant.consumer.id;
    const bad = (promise: Promise<unknown>, rule: RegExp) =>
      expect(promise).rejects.toThrow(rule);
    await bad(
      db.storeDomain.create({
        data: { consumer_id: id, hostname: 'Shop.Example.com', kind: 'CUSTOM' },
      }),
      /store_domains_hostname_lowercase/,
    );
    await bad(
      db.storeDomain.create({
        data: {
          consumer_id: id,
          hostname: 'bad_host.example.com',
          kind: 'CUSTOM',
        },
      }),
      /store_domains_hostname_shape/,
    );
    await bad(
      db.storeDomain.create({
        data: {
          consumer_id: id,
          hostname: 'www.shop.example.com',
          kind: 'CUSTOM',
          is_primary: true,
        },
      }),
      /Unique constraint failed/,
    );
    await bad(
      db.storeDomain.create({
        data: {
          consumer_id: id,
          hostname: `${tenant.consumer.subdomain}.localhost`,
          kind: 'CUSTOM',
        },
      }),
      /Unique constraint/,
    );
    await bad(
      db.storeDomain.create({
        data: { consumer_id: id, hostname: 'two.localhost', kind: 'SUBDOMAIN' },
      }),
      /Unique constraint failed/,
    );
    await bad(
      db.branch.create({
        data: { consumer_id: id, name: 'Second online', is_online: true },
      }),
      /Unique constraint failed/,
    );
    await bad(
      db.storefrontVersion.create({
        data: { consumer_id: id, status: 'DRAFT', data: {} },
      }),
      /Unique constraint failed/,
    );
    await store.publish(id);
    await bad(
      db.storefrontVersion.create({
        data: {
          consumer_id: id,
          status: 'PUBLISHED',
          data: {},
          published_at: new Date(),
        },
      }),
      /Unique constraint failed/,
    );
    await bad(
      db.storefrontVersion.create({
        data: { consumer_id: id, status: 'ARCHIVED', data: {} },
      }),
      /storefront_versions_published_at/,
    );
    await bad(
      db.storeDeliverySetting.update({
        where: { consumer_id: id },
        data: { inside_dhaka: -1 },
      }),
      /store_delivery_settings_non_negative/,
    );
    await bad(
      db.store.update({
        where: { consumer_id: id },
        data: { status: 'SUSPENDED' },
      }),
      /stores_suspended_reason_matches_status/,
    );
    const product = await db.product.create({
      data: { consumer_id: id, name: 'Shirt' },
    });
    await bad(
      db.productWeb.create({
        data: { consumer_id: id, product_id: product.id, slug: 'Has Space' },
      }),
      /product_web_slug_shape/,
    );
    await bad(
      db.productWeb.create({
        data: {
          consumer_id: id,
          product_id: product.id,
          slug: 'shirt',
          is_published: true,
        },
      }),
      /product_web_published_at/,
    );
  });

  // ------------------------------------------------- public host resolution

  const sign = (
    host: string,
    at = Math.floor(Date.now() / 1000),
    withSecret = secret,
  ) => ({
    'X-Store-Host': host,
    'X-Store-Timestamp': String(at),
    'X-Store-Signature': signStoreHost(host, at, withSecret),
  });
  const getPublic = (path: string, headers: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .get(`/api/v1/public/store${path}`)
      .set('Host', 'localhost')
      .set(headers);

  it('[BE-STORE-170] {StorePublicService.resolve} (happy-path) a signed known host returns the shop id, primary host, status and, only while LIVE, the published version', async () => {
    const { tenant } = await shopWithStore();
    const host = `${tenant.consumer.subdomain}.localhost`;
    const draft = await getPublic(`/resolve?host=${host}`, sign(host));
    expect(draft.status).toBe(200);
    expect(draft.body).toEqual({
      shop_id: tenant.consumer.id,
      host,
      primary_host: host,
      is_primary_host: true,
      status: 'DRAFT',
      currency: 'BDT',
      preview: false,
      tracking: null,
      seo: {
        indexable: false,
        search_console_token: null,
        local_business: false,
      },
      published_version: null,
    });
    await store.publish(tenant.consumer.id);
    const live = await getPublic(`/resolve?host=${host}`, sign(host));
    expect(live.body.status).toBe('LIVE');
    const version = await db.storefrontVersion.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id, status: 'PUBLISHED' },
    });
    expect(live.body.published_version).toEqual({
      id: version.id,
      published_at: version.published_at!.toISOString(),
      data: version.data,
      media: {},
    });
    // the query may carry a port or upper case; it is the signed host that counts
    const sloppy = await getPublic(
      `/resolve?host=${host.toUpperCase()}:3003`,
      sign(host),
    );
    expect(sloppy.status).toBe(200);
    expect(sloppy.body.shop_id).toBe(tenant.consumer.id);
  });

  it('[BE-STORE-171] {StorePublicService.resolve} (failure) a host that belongs to no store is a plain 404, also for a deleted shop', async () => {
    const { tenant } = await shopWithStore();
    const unknown = await getPublic(
      '/resolve?host=nobody.localhost',
      sign('nobody.localhost'),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({
      statusCode: 404,
      message: 'Store not found.',
      error: 'Not Found',
    });
    const host = `${tenant.consumer.subdomain}.localhost`;
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { deleted_at: new Date() },
    });
    expect((await getPublic(`/resolve?host=${host}`, sign(host))).status).toBe(
      404,
    );
  });

  it('[BE-STORE-172] the public routes trust a host only when its signature is valid: no headers, a wrong secret, a stale time, another host’s signature and a missing secret are all the same 403', async () => {
    const { tenant } = await shopWithStore();
    const host = `${tenant.consumer.subdomain}.localhost`;
    const forbidden = {
      statusCode: 403,
      message: 'Invalid store signature.',
      error: 'Forbidden',
    };
    const cases: Record<string, Record<string, string>> = {
      'no headers': {},
      'wrong secret': sign(host, undefined, 'x'.repeat(40)),
      'stale timestamp': sign(host, Math.floor(Date.now() / 1000) - 3600),
      'a signature for another host': {
        ...sign('other.localhost'),
        'X-Store-Host': host,
      },
      'only the host': { 'X-Store-Host': host },
    };
    for (const [name, headers] of Object.entries(cases)) {
      const response = await getPublic(`/resolve?host=${host}`, headers);
      expect({ name, status: response.status, body: response.body }).toEqual({
        name,
        status: 403,
        body: forbidden,
      });
    }
    expect((await getPublic('/config', {})).status).toBe(403);
  });

  it('[BE-STORE-173] {StorePublicService.resolve} (failure) the host in the query must be the signed host, so one shop’s signature cannot read another shop', async () => {
    const a = await shopWithStore();
    const b = await shopWithStore();
    const hostA = `${a.tenant.consumer.subdomain}.localhost`;
    const hostB = `${b.tenant.consumer.subdomain}.localhost`;
    const mismatch = await getPublic(`/resolve?host=${hostB}`, sign(hostA));
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.message).toBe(
      'The host does not match the signed host.',
    );
    expect((await getPublic('/resolve', sign(hostA))).status).toBe(400);
    expect(
      (await getPublic(`/resolve?host=${hostB}`, sign(hostB))).body.shop_id,
    ).toBe(b.tenant.consumer.id);
  });

  it('[BE-STORE-174] {StorePublicService.resolve} (happy-path) a shop whose plan lost the feature reads SUSPENDED at once, with no published version, even before any sweep ran', async () => {
    const { tenant } = await shopWithStore();
    const host = `${tenant.consumer.subdomain}.localhost`;
    await store.publish(tenant.consumer.id);
    // the override route is the quickest way to switch the feature off for one shop
    // the feature goes away without the plan-change code running (an override that expired, a sweep that has not run yet):
    // the store row still says LIVE, but the public answer must not
    await db.consumerFeatureOverride.create({
      data: {
        consumer_id: tenant.consumer.id,
        feature_key: 'online_store',
        enabled: false,
      },
    });
    await db.rolePermission.deleteMany({
      where: {
        role: { consumer_id: tenant.consumer.id },
        permission: { feature_key: 'online_store' },
      },
    });
    expect((await storeRow(tenant.consumer.id)).status).toBe('LIVE');
    await clearCache();
    const response = await getPublic(`/resolve?host=${host}`, sign(host));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'SUSPENDED',
      published_version: null,
    });
  });

  it('[BE-STORE-175] {StorePublicService.config} (happy-path) the signed host’s public settings: name, currency, delivery and the enabled payment methods only', async () => {
    const { tenant } = await shopWithStore();
    const host = `${tenant.consumer.subdomain}.localhost`;
    const response = await getPublic('/config', sign(host));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      shop_name: tenant.consumer.company_name,
      logo: null,
      business: null,
      status: 'DRAFT',
      currency: 'BDT',
      delivery: {
        inside_dhaka: 80,
        outside_dhaka: 130,
        free_over: null,
        free_over_scope: 'ALL',
        few_left_threshold: 5,
      },
      payment_methods: [{ method: 'COD', instructions: null }],
    });
    await db.storePaymentMethod.updateMany({
      where: { consumer_id: tenant.consumer.id },
      data: { enabled: false },
    });
    expect(
      (await getPublic('/config', sign(host))).body.payment_methods,
    ).toEqual([]);
    expect((await getPublic('/config', sign('nobody.localhost'))).status).toBe(
      404,
    );
    // the shop is found from the signed host; the answer never carries the shop id
    expect(response.body).not.toHaveProperty('shop_id');
  });

  it('[BE-STORE-177] {StorePublicService.config} (failure) a host that belongs to no store has no settings', async () => {
    await expect(publicStore.config('nobody.localhost')).rejects.toThrow(
      'Store not found.',
    );
  });

  it('[BE-STORE-176] {StorePublicService.resolve} (happy-path) called directly it answers like the route', async () => {
    const { tenant } = await shopWithStore();
    const host = `${tenant.consumer.subdomain}.localhost`;
    expect(await publicStore.resolve(host.toUpperCase())).toMatchObject({
      shop_id: tenant.consumer.id,
      host,
    });
    await expect(publicStore.resolve('::')).rejects.toThrow('Store not found.');
  });
});
