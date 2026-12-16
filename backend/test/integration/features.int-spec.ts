import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { createTenant, seedPermissionCatalog } from '../factories';
import { ConsumerPermission } from '../../src/auth/enums/consumerPermissions.enum';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { ConsumerFeatureService } from '../../src/admin/consumer/services/consumer-feature.service';
import { PlanService } from '../../src/admin/plan/services/plan.service';
import { UsersService } from '../../src/consumer/users/services/users.service';
import { FeatureService } from '../../src/common/features/feature.service';
import { FEATURES } from '../../src/common/features/feature-keys';
import { enforceEntitlements } from '../../src/common/features/entitlements';
import {
  FeatureCache,
  FEATURE_CACHE,
} from '../../src/common/features/feature-cache';

import { PERMISSION_CATALOG } from '../../src/common/features/permission-catalog';

const STORE = 'online_store';
const SMS = 'messaging.sms';

describe('plan features, overrides and entitlements (real database)', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;
  let features: FeatureService;
  let plans: PlanService;
  let overrides: ConsumerFeatureService;
  let consumers: ConsumerService;
  let users: UsersService;
  let cache: FeatureCache;

  beforeAll(async () => {
    boot = await bootDomain();
    features = boot.get(FeatureService);
    plans = boot.get(PlanService);
    overrides = boot.get(ConsumerFeatureService);
    consumers = boot.get(ConsumerService);
    users = boot.get(UsersService);
    cache = boot.app.get(FEATURE_CACHE, { strict: false });
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
    await seedPermissionCatalog(db);
    await cache.clear();
  });
  afterEach(() => w.check());

  const cid = () => w.tenant.consumer.id;
  const failure = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: any) => e,
    );
  const idsOf = async (actions: string[]) =>
    (await db.permission.findMany({ where: { action: { in: actions } } })).map(
      (p) => p.id,
    );
  const actionsOf = async (roleId: number) =>
    (
      await db.rolePermission.findMany({
        where: { role_id: roleId },
        include: { permission: true },
      })
    )
      .map((r) => r.permission.action)
      .sort();
  /** A plan holding the given permissions and features, as the plan editor would save it */
  const makePlan = async (
    name: string,
    actions: string[],
    featureRows: { key: string; limit?: number | null }[],
  ) =>
    db.plan.create({
      data: {
        name,
        price: 10,
        permissions: {
          create: (await idsOf(actions)).map((permission_id) => ({
            permission_id,
          })),
        },
        features: {
          create: featureRows.map((f) => ({
            feature_key: f.key,
            limit_value: f.limit ?? null,
          })),
        },
      },
    });
  const STORE_ACTIONS = [
    'online_store.view',
    'online_store.orders',
    'online_store.orders.view', // managing web orders needs seeing them (D-130)
  ];
  /** An add-on override unlocks every permission of its feature, not only the ones a plan lists */
  const ALL_STORE_ACTIONS = PERMISSION_CATALOG.filter(
    (p) => p.featureKey === STORE,
  ).map((p) => p.action);
  /** The tenant on a plan with the Online Store, an Admin role with everything, and one staff role */
  const onStorePlan = async () => {
    const plan = await makePlan(
      'Store plan',
      ['sales', 'customers', ...STORE_ACTIONS],
      [{ key: STORE }, { key: 'online_store.products', limit: 500 }],
    );
    await consumers.update(cid(), { plan_id: plan.id });
    const staff = await w.tenant.user([
      ConsumerPermission.sales,
      'online_store.view',
      'online_store.orders',
    ]);
    return { plan, staff };
  };

  describe('FeatureService', () => {
    it('[BE-FEAT-010] {FeatureService.list} {FeatureService.has} {FeatureService.limit} a shop has the features of its plan, with their limits', async () => {
      const plan = await makePlan(
        'P',
        [],
        [{ key: STORE }, { key: 'online_store.products', limit: 500 }],
      );
      await consumers.update(cid(), { plan_id: plan.id });
      expect(await features.has(cid(), STORE)).toBe(true);
      expect(await features.has(cid(), SMS)).toBe(false);
      expect(await features.limit(cid(), 'online_store.products')).toBe(500);
      // null = unlimited; a feature the shop does not have has a limit of 0
      expect(await features.limit(cid(), STORE)).toBeNull();
      expect(await features.limit(cid(), SMS)).toBe(0);
      expect(
        (await features.list(cid())).map((f) => [f.key, f.limit, f.source]),
      ).toEqual([
        [STORE, null, 'plan'],
        ['online_store.products', 500, 'plan'],
      ]);
      // another shop on another plan is not affected
      expect(await features.has(w.bystander.consumer.id, STORE)).toBe(false);
    });

    it('[BE-FEAT-011] {FeatureService.has} {FeatureService.limit} an unexpired override beats the plan: it adds a feature, replaces a limit or switches a feature off; an expired one is ignored', async () => {
      const plan = await makePlan(
        'P',
        [],
        [{ key: STORE }, { key: 'online_store.products', limit: 500 }],
      );
      await consumers.update(cid(), { plan_id: plan.id });
      const future = new Date(Date.now() + 86_400_000);
      const past = new Date(Date.now() - 86_400_000);
      await db.consumerFeatureOverride.createMany({
        data: [
          { consumer_id: cid(), feature_key: SMS, enabled: true },
          {
            consumer_id: cid(),
            feature_key: 'online_store.products',
            enabled: true,
            limit_value: 50,
            expires_at: future,
          },
          // the plan has no domains feature; an expired trial adds nothing
          {
            consumer_id: cid(),
            feature_key: 'online_store.custom_domains',
            enabled: true,
            expires_at: past,
          },
          // switched off for this shop although the plan has it
          {
            consumer_id: cid(),
            feature_key: STORE,
            enabled: false,
            expires_at: future,
          },
        ],
      });
      expect(await features.has(cid(), SMS)).toBe(true);
      expect(
        (await features.list(cid())).find((f) => f.key === SMS)?.source,
      ).toBe('override');
      expect(await features.limit(cid(), 'online_store.products')).toBe(50);
      expect(await features.has(cid(), 'online_store.custom_domains')).toBe(
        false,
      );
      expect(await features.has(cid(), STORE)).toBe(false);

      // an expired "switched off" row no longer hides the plan's feature
      await db.consumerFeatureOverride.update({
        where: {
          consumer_id_feature_key: { consumer_id: cid(), feature_key: STORE },
        },
        data: { expires_at: past },
      });
      await features.invalidateConsumer(cid());
      expect(await features.has(cid(), STORE)).toBe(true);
    });

    it('[BE-FEAT-012] {FeatureService.list} {FeatureService.invalidateConsumer} {FeatureService.invalidateAll} answers are cached until invalidated', async () => {
      const plan = await makePlan('P', [], [{ key: STORE }]);
      await consumers.update(cid(), { plan_id: plan.id });
      expect(await features.has(cid(), STORE)).toBe(true);
      await db.planFeature.deleteMany({ where: { plan_id: plan.id } });
      // still the cached answer
      expect(await features.has(cid(), STORE)).toBe(true);
      await features.invalidateConsumer(cid());
      expect(await features.has(cid(), STORE)).toBe(false);

      await db.planFeature.create({
        data: { plan_id: plan.id, feature_key: STORE },
      });
      expect(await features.has(cid(), STORE)).toBe(false);
      await features.invalidateAll();
      expect(await features.has(cid(), STORE)).toBe(true);
    });

    it('[BE-FEAT-013] {FeatureService.sweepExpiredOverrides} a feature whose override ran out is taken from every role of the shop, once the sweep runs', async () => {
      const plan = await makePlan(
        'No store',
        ['sales', 'customers', ...STORE_ACTIONS],
        [],
      );
      await consumers.update(cid(), { plan_id: plan.id });
      // a trial of the Online Store ends: until then the Admin role holds the store permissions
      await overrides.upsert(cid(), STORE, {
        enabled: true,
        expires_at: new Date(Date.now() + 3_600_000),
      });
      const staff = await w.tenant.user([
        ConsumerPermission.sales,
        'online_store.view',
      ]);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        expect.arrayContaining(STORE_ACTIONS),
      );

      // the trial ends (time passes)
      await db.consumerFeatureOverride.updateMany({
        where: { consumer_id: cid() },
        data: { expires_at: new Date(Date.now() - 1_000) },
      });
      // a sweep that only looks at the last minute misses nothing recent but is not needed here: ask for everything
      expect(await features.sweepExpiredOverrides(new Date())).toEqual([cid()]);

      expect(await features.has(cid(), STORE)).toBe(false);
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
      expect(await actionsOf(w.tenant.adminRole.id)).not.toEqual(
        expect.arrayContaining(['online_store.view']),
      );
      // the other shop was never part of it
      expect(await features.sweepExpiredOverrides(new Date())).toEqual([cid()]);
    });

    it('[BE-FEAT-014] {FeatureService.sweepExpiredOverrides} a periodic sweep only looks back a limited time, and overrides that have not expired are left alone', async () => {
      const plan = await makePlan(
        'No store',
        ['sales', 'online_store.view'],
        [],
      );
      await consumers.update(cid(), { plan_id: plan.id });
      const staff = await w.tenant.user([
        ConsumerPermission.sales,
        'online_store.view',
      ]);
      // the role holds a permission that only a (now long expired) override justified; it was never swept
      await db.consumerFeatureOverride.create({
        data: {
          consumer_id: cid(),
          feature_key: STORE,
          enabled: true,
          expires_at: new Date(Date.now() - 3 * 86_400_000),
        },
      });
      const now = new Date();
      expect(await features.sweepExpiredOverrides(now, 3_600_000)).toEqual([]);
      expect(await actionsOf(staff.role_id)).toContain('online_store.view');
      expect(await features.sweepExpiredOverrides(now)).toEqual([cid()]);
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);

      // an override that is still running is not swept
      await db.consumerFeatureOverride.update({
        where: {
          consumer_id_feature_key: { consumer_id: cid(), feature_key: STORE },
        },
        data: { expires_at: new Date(Date.now() + 3_600_000) },
      });
      expect(await features.sweepExpiredOverrides(new Date())).toEqual([]);
    });
  });

  describe('plan features (PlanService)', () => {
    it('[BE-FEAT-015] {PlanService.create} {PlanService.findAll} {PlanService.findOne} {PlanService.listFeatureDefinitions} a plan is created with its features and limits, and they are returned with the plan', async () => {
      const ids = await idsOf(['sales', 'online_store.view']);
      const created = await plans.create({
        name: 'With store',
        price: 99,
        permission_ids: ids,
        features: [
          { key: STORE },
          { key: 'online_store.custom_domains', limit: 2 },
        ],
      });
      const one: any = await plans.findOne(created.id);
      expect(
        one.features.map((f: any) => [f.feature_key, f.limit_value]),
      ).toEqual([
        [STORE, null],
        ['online_store.custom_domains', 2],
      ]);
      const all: any[] = await plans.findAll();
      expect(all.find((p) => p.id === created.id).features).toHaveLength(2);
      expect(plans.listFeatureDefinitions()).toBe(FEATURES);
    });

    it('[BE-FEAT-016] {PlanService.create} {PlanService.update} bad feature input is a readable 400: unknown key, a key listed twice, a limit on a switch', async () => {
      const base = { name: 'X', price: 1, permission_ids: [] as number[] };
      const messages = [
        await failure(plans.create({ ...base, features: [{ key: 'nope' }] })),
        await failure(
          plans.create({ ...base, features: [{ key: STORE }, { key: STORE }] }),
        ),
        await failure(
          plans.create({ ...base, features: [{ key: STORE, limit: 3 }] }),
        ),
        await failure(
          plans.update(w.tenant.plan.id, { features: [{ key: 'nope' }] }),
        ),
      ];
      for (const e of messages) expect(e).toBeInstanceOf(BadRequestException);
      expect(messages.map((e) => e.message)).toEqual([
        'Unknown feature "nope".',
        'The feature "online_store" is listed twice.',
        'Online Store does not take a limit.',
        'Unknown feature "nope".',
      ]);
      expect(await db.plan.count({ where: { name: 'X' } })).toBe(0);
    });

    it('[BE-FEAT-017] {PlanService.create} {PlanService.update} a permission that needs a feature cannot be in a plan without that feature', async () => {
      const ids = await idsOf(['sales', 'online_store.view']);
      const create = await failure(
        plans.create({ name: 'Y', price: 1, permission_ids: ids }),
      );
      expect(create).toBeInstanceOf(BadRequestException);
      expect(create.message).toBe(
        'The permission "View Online Store" needs the feature "Online Store", which this plan does not include.',
      );
      expect(await db.plan.count({ where: { name: 'Y' } })).toBe(0);

      const { plan } = await onStorePlan();
      // dropping the feature while the plan still lists its permissions is refused ...
      const dropFeature = await failure(
        plans.update(plan.id, { features: [] }),
      );
      expect(dropFeature).toBeInstanceOf(BadRequestException);
      // ... and so is adding a permission that needs a feature the plan lacks
      const noStore = await makePlan('No store', ['sales'], []);
      const addPermission = await failure(
        plans.update(noStore.id, { permission_ids: ids }),
      );
      expect(addPermission).toBeInstanceOf(BadRequestException);
      expect(
        await db.planPermission.count({ where: { plan_id: noStore.id } }),
      ).toBe(1);
    });

    it('[BE-FEAT-018] {PlanService.update} removing a feature from a plan takes its permissions from every role of every shop on it, and adding one gives the Admin role what it unlocks', async () => {
      const { plan, staff } = await onStorePlan();
      expect(await actionsOf(staff.role_id)).toEqual([
        'online_store.orders',
        'online_store.view',
        'sales',
      ]);

      // the editor sends the features and the permissions that still fit them
      await plans.update(plan.id, {
        features: [{ key: 'online_store.products', limit: 500 }],
        permission_ids: await idsOf(['sales', 'customers']),
      });
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual([
        'customers',
        'sales',
      ]);
      expect(await features.has(cid(), STORE)).toBe(false);

      // the feature comes back with its permissions: Admin gets them, staff do not
      await plans.update(plan.id, {
        features: [{ key: STORE }],
        permission_ids: await idsOf(['sales', 'customers', ...STORE_ACTIONS]),
      });
      expect(await features.has(cid(), STORE)).toBe(true);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        ['customers', 'sales', ...STORE_ACTIONS].sort(),
      );
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
    });

    it('[BE-FEAT-019] {PlanService.update} a features-only update keeps the plan permissions and a permissions-only update keeps the features; limits can be changed and cleared', async () => {
      const { plan } = await onStorePlan();
      await plans.update(plan.id, {
        features: [{ key: STORE }, { key: 'online_store.products', limit: 20 }],
      });
      let row = await db.planFeature.findUniqueOrThrow({
        where: {
          plan_id_feature_key: {
            plan_id: plan.id,
            feature_key: 'online_store.products',
          },
        },
      });
      expect(row.limit_value).toBe(20);
      expect(await features.limit(cid(), 'online_store.products')).toBe(20);
      await plans.update(plan.id, {
        features: [{ key: STORE }, { key: 'online_store.products' }],
      });
      row = await db.planFeature.findUniqueOrThrow({ where: { id: row.id } });
      expect(row.limit_value).toBeNull();
      expect(await features.limit(cid(), 'online_store.products')).toBeNull();
      expect(
        await db.planPermission.count({ where: { plan_id: plan.id } }),
      ).toBe(5);
      await plans.update(plan.id, {
        permission_ids: await idsOf(['sales', 'online_store.view']),
      });
      expect(await db.planFeature.count({ where: { plan_id: plan.id } })).toBe(
        2,
      );
    });
  });

  describe('per-shop overrides (ConsumerFeatureService)', () => {
    it('[BE-FEAT-020] {ConsumerFeatureService.upsert} {ConsumerFeatureService.list} an add-on override gives the shop the feature and its Admin role the permissions, never staff roles, and records who granted it', async () => {
      const plan = await makePlan(
        'Plain',
        ['sales', 'customers', ...STORE_ACTIONS],
        [],
      );
      await consumers.update(cid(), { plan_id: plan.id });
      const staff = await w.tenant.user([ConsumerPermission.sales]);
      const admin = await db.superAdmin.create({
        data: {
          name: 'Grantor',
          email: 'grantor@example.test',
          password: 'x',
          role_id: (
            await db.superAdminRole.create({ data: { name: 'Grant role' } })
          ).id,
        },
      });
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual([
        'customers',
        'sales',
      ]);

      const expires = new Date(Date.now() + 86_400_000);
      const saved = await overrides.upsert(
        cid(),
        STORE,
        {
          enabled: true,
          expires_at: expires,
          reason: 'Trial for Flamingo',
        },
        admin.id,
      );
      expect(saved).toMatchObject({
        consumer_id: cid(),
        feature_key: STORE,
        enabled: true,
        reason: 'Trial for Flamingo',
        granted_by_id: admin.id,
      });
      expect(await features.has(cid(), STORE)).toBe(true);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        ['customers', 'sales', ...ALL_STORE_ACTIONS].sort(),
      );
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);

      const listed: any = await overrides.list(cid());
      expect(listed.definitions).toBe(FEATURES);
      expect(listed.overrides).toHaveLength(1);
      expect(listed.overrides[0]).toMatchObject({
        feature_key: STORE,
        expired: false,
        granted_by: { id: admin.id, name: 'Grantor' },
      });
      expect(listed.effective).toEqual([
        { key: STORE, limit: null, source: 'override' },
      ]);
      // the shop's own plan and its features, for the side-by-side view in the admin app
      expect(listed.plan).toEqual({
        id: expect.any(Number),
        name: expect.any(String),
        features: [],
      });
    });

    it('[BE-FEAT-021] {ConsumerFeatureService.upsert} saving again replaces the row (one per shop and feature); switching a plan feature off takes its permissions from every role at once', async () => {
      const { staff } = await onStorePlan();
      await overrides.upsert(cid(), STORE, {
        enabled: false,
        reason: 'Abuse',
      });
      expect(await features.has(cid(), STORE)).toBe(false);
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual([
        'customers',
        'sales',
      ]);
      await overrides.upsert(cid(), STORE, {
        enabled: true,
        limit_value: null,
      });
      expect(
        await db.consumerFeatureOverride.count({
          where: { consumer_id: cid() },
        }),
      ).toBe(1);
      expect(await features.has(cid(), STORE)).toBe(true);
      // the Admin role regains what the feature unlocks; the staff role does not
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        ['customers', 'sales', ...ALL_STORE_ACTIONS].sort(),
      );
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
    });

    it('[BE-FEAT-022] {ConsumerFeatureService.remove} removing the override returns the shop to its plan and strips what the plan does not give', async () => {
      const plan = await makePlan('Plain', ['sales', ...STORE_ACTIONS], []);
      await consumers.update(cid(), { plan_id: plan.id });
      await overrides.upsert(cid(), STORE, { enabled: true });
      const staff = await w.tenant.user([
        ConsumerPermission.sales,
        'online_store.view',
      ]);
      await expect(overrides.remove(cid(), STORE)).resolves.toEqual({
        success: true,
      });
      expect(await features.has(cid(), STORE)).toBe(false);
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(['sales']);
      const again = await failure(overrides.remove(cid(), STORE));
      expect(again).toBeInstanceOf(NotFoundException);
      expect(again.message).toBe('Override not found');
    });

    it('[BE-FEAT-038] {ConsumerFeatureService.remove} {FeatureService.sweepExpiredOverrides} ending an override that switched a plan feature off (removed, or ran out) gives the Admin role its permissions back, never staff roles', async () => {
      const { staff } = await onStorePlan();
      await overrides.upsert(cid(), STORE, { enabled: false });
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual([
        'customers',
        'sales',
      ]);
      await overrides.remove(cid(), STORE);
      expect(await features.has(cid(), STORE)).toBe(true);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        ['customers', 'sales', ...STORE_ACTIONS].sort(),
      );
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);

      // the same when a temporary "off" ran out
      await overrides.upsert(cid(), STORE, {
        enabled: false,
        expires_at: new Date(Date.now() + 3_600_000),
      });
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual([
        'customers',
        'sales',
      ]);
      await db.consumerFeatureOverride.updateMany({
        where: { consumer_id: cid() },
        data: { expires_at: new Date(Date.now() - 1_000) },
      });
      expect(await features.sweepExpiredOverrides(new Date())).toEqual([cid()]);
      expect(await features.has(cid(), STORE)).toBe(true);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
        ['customers', 'sales', ...STORE_ACTIONS].sort(),
      );
    });

    it('[BE-FEAT-023] {ConsumerFeatureService.upsert} {ConsumerFeatureService.remove} {ConsumerFeatureService.list} input is checked and a shop that does not exist (or was deleted) is a 404', async () => {
      const attempt = async (promise: Promise<unknown>) =>
        (await failure(promise))?.message;
      expect(
        await attempt(
          overrides.upsert(cid(), 'nope', { enabled: true } as any),
        ),
      ).toBe('Unknown feature "nope".');
      expect(
        await attempt(
          overrides.upsert(cid(), STORE, {
            enabled: true,
            limit_value: 3,
          } as any),
        ),
      ).toBe('Online Store does not take a limit.');
      expect(
        await attempt(
          overrides.upsert(cid(), STORE, {
            enabled: true,
            expires_at: new Date(Date.now() - 1000),
          } as any),
        ),
      ).toBe('The expiry date must be in the future.');
      expect(
        await attempt(
          overrides.upsert(999999, STORE, { enabled: true } as any),
        ),
      ).toBe('Consumer not found');
      expect(await attempt(overrides.list(999999))).toBe('Consumer not found');
      expect(await attempt(overrides.remove(999999, STORE))).toBe(
        'Consumer not found',
      );
      await db.consumer.update({
        where: { id: cid() },
        data: { deleted_at: new Date() },
      });
      expect(await attempt(overrides.list(cid()))).toBe('Consumer not found');
      await db.consumer.update({
        where: { id: cid() },
        data: { deleted_at: null },
      });
      expect(await db.consumerFeatureOverride.count()).toBe(0);
    });

    it('[BE-FEAT-024] {ConsumerFeatureService.upsert} an override on one shop never changes another shop, and a limit on an off override is dropped', async () => {
      const { staff } = await onStorePlan();
      const bystanderRoles = await db.rolePermission.count({
        where: { role: { consumer_id: w.bystander.consumer.id } },
      });
      await overrides.upsert(cid(), 'online_store.products', {
        enabled: false,
        limit_value: 10,
      });
      const row = await db.consumerFeatureOverride.findFirstOrThrow({
        where: { consumer_id: cid() },
      });
      expect(row.limit_value).toBeNull();
      expect(await features.has(w.bystander.consumer.id, STORE)).toBe(false);
      expect(
        await db.rolePermission.count({
          where: { role: { consumer_id: w.bystander.consumer.id } },
        }),
      ).toBe(bystanderRoles);
      expect(await actionsOf(staff.role_id)).toContain('online_store.view');
    });
  });

  describe('permissions follow features', () => {
    it('[BE-FEAT-025] {ConsumerUsersService.permissionOptions} the role editor lists only permissions the shop is entitled to, with group, label and description', async () => {
      const plan = await makePlan(
        'No store yet',
        ['sales', 'online_store.view', 'messaging.send'],
        [],
      );
      // a plan row for a gated permission without the feature cannot come from the editor, but old data may hold one
      await consumers.update(cid(), { plan_id: plan.id });
      const before: any[] = await users.permissionOptions(cid());
      expect(before.map((o) => o.action)).toEqual(['sales']);

      await db.planFeature.create({
        data: { plan_id: plan.id, feature_key: STORE },
      });
      await features.invalidateAll();
      const after: any[] = await users.permissionOptions(cid());
      expect(after.map((o) => o.action)).toEqual([
        'sales',
        'online_store.view',
      ]);
      expect(after[1]).toEqual({
        label: 'online_store.view',
        value: expect.any(Number),
        action: 'online_store.view',
        module: 'ONLINE_STORE',
        title: 'View Online Store',
        description: expect.stringContaining('Online Store menu'),
        feature_key: STORE,
        alt_feature_keys: [],
        requires: { permissions: [], features: [] },
      });
      expect(after[0]).toMatchObject({
        module: 'POS',
        title: 'Sales',
        feature_key: null,
      });
    });

    it('[BE-FEAT-026] {ConsumerUsersService.permissionOptions} {ConsumerUsersService.createRole} {ConsumerUsersService.updateRole} an add-on override lists and allows the feature’s permissions; without it a role cannot hold them', async () => {
      const plan = await makePlan('Plain', ['sales', ...STORE_ACTIONS], []);
      await consumers.update(cid(), { plan_id: plan.id });
      const [view] = await idsOf(['online_store.view']);
      const blocked = await failure(
        users.createRole({ name: 'Store', permission_ids: [view] }, cid()),
      );
      expect(blocked).toBeInstanceOf(BadRequestException);
      expect(blocked.message).toBe(
        'One or more permissions are not included in your plan',
      );
      expect(await db.role.count({ where: { name: 'Store' } })).toBe(0);

      await overrides.upsert(cid(), STORE, { enabled: true });
      const role: any = await users.createRole(
        { name: 'Store', permission_ids: [view] },
        cid(),
      );
      expect(role.permissions.map((p: any) => p.permission.action)).toEqual([
        'online_store.view',
      ]);
      expect(
        (await users.permissionOptions(cid())).map((o: any) => o.action),
      ).toEqual(['sales', ...ALL_STORE_ACTIONS]);

      await overrides.remove(cid(), STORE);
      // the role lost the permission with the feature, and it cannot be given again
      expect(await actionsOf(role.id)).toEqual([]);
      const again = await failure(
        users.updateRole(
          role.id,
          { name: 'Store', permission_ids: [view] },
          cid(),
        ),
      );
      expect(again).toBeInstanceOf(BadRequestException);
    });

    it('[BE-FEAT-027] {ConsumerService.create} a new shop’s Admin and Cash In Charge roles get only permissions its plan and features allow', async () => {
      const gatedOnly = await makePlan(
        'Gated no feature',
        ['sales', 'customers', 'online_store.view'],
        [],
      );
      const created: any = await consumers.create({
        company_name: 'Gate Shop',
        name: 'Owner',
        subdomain: 'gateshop',
        plan_id: gatedOnly.id,
        email: 'owner@gateshop.test',
        password: 'Passw0rd!Passw0rd',
      } as any);
      const roles = await db.role.findMany({
        where: { consumer_id: created.consumer.id },
      });
      const held = Object.fromEntries(
        await Promise.all(
          roles.map(async (r) => [r.name, await actionsOf(r.id)] as const),
        ),
      );
      expect(held).toEqual({
        Admin: ['customers', 'sales'],
        'Cash In Charge': ['customers', 'sales'],
      });

      const withStore = await makePlan(
        'Gated with feature',
        ['sales', 'online_store.view'],
        [{ key: STORE }],
      );
      const second: any = await consumers.create({
        company_name: 'Store Shop',
        name: 'Owner',
        subdomain: 'storeshop',
        plan_id: withStore.id,
        email: 'owner@storeshop.test',
        password: 'Passw0rd!Passw0rd',
      } as any);
      const adminRole = await db.role.findFirstOrThrow({
        where: { consumer_id: second.consumer.id, is_admin: true },
      });
      expect(await actionsOf(adminRole.id)).toEqual([
        'online_store.view',
        'sales',
      ]);
    });

    it('[BE-FEAT-028] {ConsumerService.update} moving a shop to a plan without the feature takes the feature’s permissions from every role and refreshes the cached features', async () => {
      const { staff } = await onStorePlan();
      expect(await features.has(cid(), STORE)).toBe(true); // cached
      const downgrade = await makePlan('Basic', ['sales'], []);
      await consumers.update(cid(), { plan_id: downgrade.id });
      expect(await features.has(cid(), STORE)).toBe(false);
      expect(await actionsOf(staff.role_id)).toEqual(['sales']);
      expect(await actionsOf(w.tenant.adminRole.id)).toEqual(['sales']);
    });

    it('[BE-FEAT-029] the invariant that every role permission is allowed by the shop’s features sees a leak (INV-23)', async () => {
      const { staff } = await onStorePlan();
      const { findViolations } = await import('../helpers/invariants');
      expect(
        (await findViolations(db)).filter((v) => v.id === 'INV-23'),
      ).toEqual([]);
      // a role keeps a permission although the feature went away (what the plan-change bug used to do)
      await db.planFeature.deleteMany({ where: { feature_key: STORE } });
      const leaks = (await findViolations(db)).filter((v) => v.id === 'INV-23');
      // the two roles of this test, plus the default store roles the feature created
      const actions = leaks.map((v) => JSON.parse(v.detail).action as string);
      expect(actions.filter((a) => a === 'online_store.orders')).toHaveLength(
        4,
      );
      expect(actions.filter((a) => a === 'online_store.view')).toHaveLength(5);
      expect(
        actions.every((a) => a.startsWith('online_store.') || a === 'sales'),
      ).toBe(true);
      expect(leaks.map((v) => JSON.parse(v.detail).role_id)).toEqual(
        expect.arrayContaining([staff.role_id, w.tenant.adminRole.id]),
      );
      // repaired through the same function the services use
      await db.$transaction((tx) =>
        enforceEntitlements(tx, cid(), { grantAdmin: false }),
      );
      expect(
        (await findViolations(db)).filter((v) => v.id === 'INV-23'),
      ).toEqual([]);
    });

    describe('any-of features (messaging works with SMS or email)', () => {
      const EMAIL = 'messaging.email';
      const MESSAGING_ACTIONS = PERMISSION_CATALOG.filter(
        (p) => p.module === 'MESSAGING',
      ).map((p) => p.action);
      // An add-on override of a messaging feature also brings the permission each one gates in another group (D-111): the
      // order SMS switches need messaging.sms, the order email switches messaging.email
      const SMS_ADDON = ['online_store.messages.sms'];
      const EMAIL_ADDON = ['online_store.messages.email'];
      const shopWith = async (name: string, keys: string[]) => {
        const plan = await makePlan(
          name,
          ['sales', ...MESSAGING_ACTIONS],
          keys.map((key) => ({ key })),
        );
        await consumers.update(cid(), { plan_id: plan.id });
        return plan;
      };

      it('[BE-FEAT-040] {ConsumerUsersService.permissionOptions} {ConsumerService.update} messaging permissions are usable with SMS alone, with email alone, with both, and not with neither', async () => {
        const listed = async () =>
          (await users.permissionOptions(cid())).map((o: any) => o.action);
        for (const [keys, allowed] of [
          [[SMS], true],
          [[EMAIL], true],
          [[SMS, EMAIL], true],
          [['campaigns'], false],
          [[], false],
        ] as [string[], boolean][]) {
          await shopWith(`Msg ${keys.join('+') || 'none'}`, keys);
          expect(await listed()).toEqual(
            allowed ? ['sales', ...MESSAGING_ACTIONS] : ['sales'],
          );
          // the Admin role follows the plan change in the same transaction
          expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
            (allowed ? ['sales', ...MESSAGING_ACTIONS] : ['sales']).sort(),
          );
        }
      });

      it('[BE-FEAT-041] {ConsumerUsersService.createRole} {ConsumerUsersService.updateRole} a role keeps messaging permissions while either feature is on and loses them when the last one goes', async () => {
        const plan = await shopWith('Both', [SMS, EMAIL]);
        const [send, view] = await idsOf(['messaging.send', 'messaging.view']);
        const role: any = await users.createRole(
          { name: 'Messenger', permission_ids: [send, view] },
          cid(),
        );
        expect(await actionsOf(role.id)).toEqual([
          'messaging.send',
          'messaging.view',
        ]);

        // SMS leaves the plan, email stays: still entitled
        await plans.update(plan.id, { features: [{ key: EMAIL }] });
        expect(await actionsOf(role.id)).toEqual([
          'messaging.send',
          'messaging.view',
        ]);
        let leaks = (
          await (await import('../helpers/invariants')).findViolations(db)
        ).filter((v) => v.id === 'INV-23');
        expect(leaks).toEqual([]);

        // a time-limited override switches email off: nothing left, the role loses the permission
        await overrides.upsert(cid(), EMAIL, {
          enabled: false,
          reason: 'Abuse',
        });
        expect(await actionsOf(role.id)).toEqual([]);
        const refused = await failure(
          users.updateRole(
            role.id,
            { name: 'Messenger', permission_ids: [send, view] },
            cid(),
          ),
        );
        expect(refused).toBeInstanceOf(BadRequestException);

        // an SMS add-on override brings back the whole group for the Admin role (any one feature is enough)
        await overrides.remove(cid(), EMAIL);
        await overrides.upsert(cid(), SMS, { enabled: true });
        expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
          ['sales', ...MESSAGING_ACTIONS, ...SMS_ADDON].sort(),
        );
        leaks = (
          await (await import('../helpers/invariants')).findViolations(db)
        ).filter((v) => v.id === 'INV-23');
        expect(leaks).toEqual([]);
      });

      it('[BE-FEAT-042] {ConsumerFeatureService.upsert} an email add-on override alone unlocks messaging permissions the plan lists no feature for', async () => {
        const plan = await makePlan(
          'Perms only',
          ['sales', ...MESSAGING_ACTIONS],
          [],
        );
        await consumers.update(cid(), { plan_id: plan.id });
        expect(await actionsOf(w.tenant.adminRole.id)).toEqual(['sales']);
        await overrides.upsert(cid(), EMAIL, { enabled: true });
        expect(await actionsOf(w.tenant.adminRole.id)).toEqual(
          ['sales', ...MESSAGING_ACTIONS, ...EMAIL_ADDON].sort(),
        );
        expect(
          (await users.permissionOptions(cid()))
            .map((o: any) => o.action)
            .sort(),
        ).toEqual(['sales', ...MESSAGING_ACTIONS, ...EMAIL_ADDON].sort());
        // and the options say which features unlock each permission
        const send: any = (await users.permissionOptions(cid())).find(
          (o: any) => o.action === 'messaging.send',
        );
        expect(send).toMatchObject({
          feature_key: SMS,
          alt_feature_keys: [EMAIL],
        });
      });

      it('[BE-FEAT-043] {PlanService.create} {PlanService.update} a plan may hold messaging permissions with either feature; with neither the 400 names both', async () => {
        const messagingIds = await idsOf(MESSAGING_ACTIONS);
        const emailOnly: any = await plans.create({
          name: 'Email only',
          price: 5,
          permission_ids: messagingIds,
          features: [{ key: EMAIL }],
        });
        expect(emailOnly.id).toBeGreaterThan(0);
        const smsOnly: any = await plans.create({
          name: 'Sms only',
          price: 5,
          permission_ids: messagingIds,
          features: [{ key: SMS }],
        });
        expect(smsOnly.id).toBeGreaterThan(0);
        const neither = await failure(
          plans.create({
            name: 'Neither',
            price: 5,
            permission_ids: messagingIds,
            features: [{ key: 'campaigns' }],
          }),
        );
        expect(neither).toBeInstanceOf(BadRequestException);
        expect(neither.message).toBe(
          'The permission "View messaging" needs one of the features "SMS messaging" or "Email messaging", which this plan does not include.',
        );
        // taking only one of the two features away keeps the permissions; taking both is refused
        await plans.update(smsOnly.id, { features: [{ key: EMAIL }] });
        const both = await failure(
          plans.update(emailOnly.id, { features: [] }),
        );
        expect(both).toBeInstanceOf(BadRequestException);
      });

      it('[BE-FEAT-044] the invariant that every role permission is allowed by the shop’s features accepts an any-of permission with either feature and sees it when both are gone (INV-23)', async () => {
        await shopWith('Email', [EMAIL]);
        const { findViolations } = await import('../helpers/invariants');
        expect(
          (await findViolations(db)).filter((v) => v.id === 'INV-23'),
        ).toEqual([]);
        await db.planFeature.deleteMany({ where: { feature_key: EMAIL } });
        const leaks = (await findViolations(db)).filter(
          (v) => v.id === 'INV-23',
        );
        expect(leaks.map((v) => JSON.parse(v.detail).action).sort()).toEqual(
          [...MESSAGING_ACTIONS].sort(),
        );
        // repaired through the same function the services use
        await db.$transaction((tx) =>
          enforceEntitlements(tx, cid(), { grantAdmin: false }),
        );
      });
    });
  });
});

// keeps the import used when the tenant factory is needed by a later case
void createTenant;
