import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  DiscoveryService,
  MetadataScanner,
  ModulesContainer,
} from '@nestjs/core';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { ConsumerPermission } from '../../src/auth/enums/consumerPermissions.enum';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { REQUIRED_FEATURE } from '../../src/common/features/feature-metadata';
import { ALL_FEATURE_KEYS } from '../../src/common/features/feature-keys';
import { requiredFeatureGroups } from '../../src/common/features/permission-dependencies';
import { StoreService } from '../../src/store/store.service';
import { createAdmin, createTenant, seedPermissionCatalog } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

/** D-130: a permission is only saved together with what it needs; legacy data is never changed silently */
describe('permission dependencies over HTTP (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let tenant: Awaited<ReturnType<typeof createTenant>>;
  let superAdmin: Awaited<ReturnType<typeof createAdmin>>;
  const id = async (action: string) =>
    (await db.permission.findUniqueOrThrow({ where: { action } })).id;
  const ids = (actions: string[]) => Promise.all(actions.map(id));

  const setPlan = async (
    permissions: string[],
    features: string[],
  ): Promise<number> => {
    const plan = await db.plan.create({
      data: {
        name: `Dep plan ${Date.now()}${Math.random()}`,
        price: 10,
        permissions: {
          create: (await ids(permissions)).map((permission_id) => ({
            permission_id,
          })),
        },
        features: { create: features.map((feature_key) => ({ feature_key })) },
      },
    });
    await context.moduleRef
      .get(ConsumerService, { strict: false })
      .update(tenant.consumer.id, { plan_id: plan.id });
    await context.app.get(FEATURE_CACHE, { strict: false }).clear();
    return plan.id;
  };
  const allActions = async () =>
    (await db.permission.findMany({ select: { action: true } })).map(
      (p) => p.action,
    );
  const asUser = async () =>
    api(context.app).as(await tenant.user([ConsumerPermission.users]));
  const asAdmin = () => api(context.app).asAdmin(superAdmin);

  beforeAll(async () => {
    context = await createTestApp();
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    tenant = await createTenant(db, { maxBranches: 2 });
    await seedPermissionCatalog(db);
    superAdmin = await createAdmin(db);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  it('[BE-DEP-100] (failure) creating a role with "Refund online payments" and not "View online payments" is a 400 naming both and the reason; nothing is created; with both it is created', async () => {
    await setPlan(await allActions(), [...ALL_FEATURE_KEYS]);
    const session = await asUser();
    const before = await db.role.count({
      where: { consumer_id: tenant.consumer.id },
    });
    const refused = await session.post('/consumer/users/roles', {
      name: 'Refunder',
      permission_ids: await ids(['online_store.payments.refund']),
    });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain(
      '"Refund online payments" needs "View online payments": Seeing refund buttons needs permission to see payments',
    );
    expect(
      await db.role.count({ where: { consumer_id: tenant.consumer.id } }),
    ).toBe(before);
    const accepted = await session.post('/consumer/users/roles', {
      name: 'Refunder',
      permission_ids: await ids([
        'online_store.payments.refund',
        'online_store.payments.view',
        'online_store.view',
      ]),
    });
    expect(accepted.status).toBe(201);
  });

  it('[BE-DEP-101] (failure) updating a role is refused the same way and keeps its permissions; renaming alone never checks; an Admin role is exempt', async () => {
    await setPlan(await allActions(), [...ALL_FEATURE_KEYS]);
    const session = await asUser();
    const created = await session.post('/consumer/users/roles', {
      name: 'Sender',
      permission_ids: await ids(['campaigns.view']),
    });
    expect(created.status).toBe(201);
    const refused = await session.patch(
      `/consumer/users/roles/${created.body.id}`,
      { permission_ids: await ids(['campaigns.send_email']) },
    );
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain(
      '"Send email campaigns" needs "View campaigns"',
    );
    expect(
      (
        await db.rolePermission.findMany({
          where: { role_id: created.body.id },
          include: { permission: true },
        })
      ).map((p) => p.permission.action),
    ).toEqual(['campaigns.view']);
    // the role editor's catalogue carries the table for the UI
    const options = await session.get('/consumer/users/plan-permissions');
    const refund = options.body.find(
      (o: { action: string }) => o.action === 'online_store.payments.refund',
    );
    expect(refund.requires.permissions[0]).toMatchObject({
      any_of: ['online_store.payments.view'],
      labels: ['View online payments'],
    });
    const admin = await db.role.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id, is_admin: true },
    });
    const adminUpdate = await session.patch(
      `/consumer/users/roles/${admin.id}`,
      { permission_ids: await ids(['campaigns.send_email']) },
    );
    expect(adminUpdate.status).toBe(200);
  });

  it('[BE-DEP-102] (regression) a role saved before the rules is never changed by them: renaming it works and its permissions stay; the audit finds it', async () => {
    await setPlan(await allActions(), [...ALL_FEATURE_KEYS]);
    const legacy = await db.role.create({
      data: {
        consumer_id: tenant.consumer.id,
        name: 'Legacy',
        permissions: {
          create: (await ids(['online_store.payments.refund'])).map(
            (permission_id) => ({ permission_id }),
          ),
        },
      },
    });
    const session = await asUser();
    const renamed = await session.patch(`/consumer/users/roles/${legacy.id}`, {
      name: 'Legacy renamed',
    });
    expect(renamed.status).toBe(200);
    expect(
      await db.rolePermission.count({ where: { role_id: legacy.id } }),
    ).toBe(1);
    const { shopRoleViolations } = await import(
      '../../src/common/features/permission-requirements'
    );
    const found = await shopRoleViolations(db, tenant.consumer.id);
    expect([...found.values()].map((v) => v.role_name)).toEqual([
      'Legacy renamed',
    ]);
  });

  it('[BE-DEP-103] (failure) a plan is refused with a missing permission or a missing plan feature, nothing saved; a complete plan is saved; a rename of a legacy plan works and keeps it as it is', async () => {
    const noView = await asAdmin().post('/admin/plans', {
      name: 'No view',
      price: 5,
      permission_ids: await ids(['online_store.view', 'online_store.orders']),
      features: [{ key: 'online_store' }],
    });
    expect(noView.status).toBe(400);
    expect(noView.body.message).toContain(
      '"Manage web orders" needs "View web orders"',
    );
    const noFeature = await asAdmin().post('/admin/plans', {
      name: 'No email feature',
      price: 5,
      permission_ids: await ids(['campaigns.view', 'campaigns.send_email']),
      features: [{ key: 'campaigns' }],
    });
    expect(noFeature.status).toBe(400);
    expect(noFeature.body.message).toContain(
      'the plan feature "Email messaging"',
    );
    expect(
      await db.plan.count({
        where: { name: { in: ['No view', 'No email feature'] } },
      }),
    ).toBe(0);
    const full = await asAdmin().post('/admin/plans', {
      name: 'Full',
      price: 5,
      permission_ids: await ids(['campaigns.view', 'campaigns.send_email']),
      features: [{ key: 'campaigns' }, { key: 'messaging.email' }],
    });
    expect(full.status).toBe(201);

    // a plan saved before the rules
    const legacy = await db.plan.create({
      data: {
        name: 'Legacy plan',
        price: 1,
        permissions: {
          create: (await ids(['promotions.manage'])).map((permission_id) => ({
            permission_id,
          })),
        },
      },
    });
    const renamed = await asAdmin().patch(`/admin/plans/${legacy.id}`, {
      name: 'Legacy plan renamed',
    });
    expect(renamed.status).toBe(200);
    expect(
      await db.planPermission.count({ where: { plan_id: legacy.id } }),
    ).toBe(1);
    const resent = await asAdmin().patch(`/admin/plans/${legacy.id}`, {
      permission_ids: await ids(['promotions.manage']),
    });
    expect(resent.status).toBe(400);
    const catalogue = await asAdmin().get('/admin/plans/permissions');
    expect(
      catalogue.body.find(
        (p: { action: string }) => p.action === 'promotions.manage',
      ).requires.permissions[0].any_of,
    ).toEqual(['promotions.view']);
  });

  it('[BE-DEP-104] (failure) a per-shop override that switches off a feature a role still needs is refused and changes nothing; Admin roles do not count', async () => {
    await setPlan(await allActions(), [...ALL_FEATURE_KEYS]);
    await db.role.create({
      data: {
        consumer_id: tenant.consumer.id,
        name: 'Mailer',
        permissions: {
          create: (await ids(['campaigns.view', 'campaigns.send_email'])).map(
            (permission_id) => ({ permission_id }),
          ),
        },
      },
    });
    const base = `/admin/consumers/${tenant.consumer.id}/feature-overrides`;
    const refused = await asAdmin().put(`${base}/messaging.email`, {
      enabled: false,
    });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('the role "Mailer"');
    expect(refused.body.message).toContain('Email messaging');
    expect(await db.consumerFeatureOverride.count()).toBe(0);
    // another feature with no dependants is fine
    const fine = await asAdmin().put(`${base}/security.two_factor`, {
      enabled: false,
    });
    expect(fine.status).toBe(200);
  });

  it('[BE-DEP-105] (happy-path) a default store role that is still unedited receives a permission the plan gains later; an edited one does not; each heal is audited (D-131)', async () => {
    const base = [
      'online_store.view',
      'online_store.orders',
      'online_store.orders.view',
      'online_store.payments.view',
      'online_store.storefront.edit',
      'online_store.products.edit',
    ];
    const planId = await setPlan(base, ['online_store']);
    const store = context.moduleRef.get(StoreService, { strict: false });
    await store.ensureStore(tenant.consumer.id);
    const held = async (name: string) =>
      (
        await db.rolePermission.findMany({
          where: { role: { consumer_id: tenant.consumer.id, name } },
          include: { permission: true },
        })
      )
        .map((p) => p.permission.action)
        .sort();
    expect(await held('Order Handler')).not.toContain('sales');
    // the shop edits Store Manager: it loses one permission, so it is no longer a pure template role
    const manager = await db.role.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id, name: 'Store Manager' },
    });
    await db.rolePermission.deleteMany({
      where: {
        role_id: manager.id,
        permission_id: await id('online_store.products.edit'),
      },
    });
    const ownRole = await db.role.create({
      data: { consumer_id: tenant.consumer.id, name: 'Mine' },
    });

    const gained = await asAdmin().patch(`/admin/plans/${planId}`, {
      permission_ids: await ids([...base, 'sales']),
    });
    expect(gained.status).toBe(200);
    expect(await held('Order Handler')).toContain('sales');
    expect(await held('Store Manager')).not.toContain('sales');
    expect(await held('Store Editor')).not.toContain('sales');
    expect(
      await db.rolePermission.count({ where: { role_id: ownRole.id } }),
    ).toBe(0);
    const audit = await db.storeAuditLog.findMany({
      where: {
        consumer_id: tenant.consumer.id,
        action: 'roles.defaults_healed',
      },
    });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].diff)).toContain('Order Handler');
    // idempotent: the same plan saved again heals nothing more
    await asAdmin().patch(`/admin/plans/${planId}`, {
      permission_ids: await ids([...base, 'sales']),
    });
    expect(
      await db.storeAuditLog.count({
        where: {
          consumer_id: tenant.consumer.id,
          action: 'roles.defaults_healed',
        },
      }),
    ).toBe(1);
  });

  it('[BE-DEP-106] (guard pairs) every route guarded by a permission of the covered groups and a feature can be reached by a shop that holds the permission through one of the features the permission lists', () => {
    const discovery = new DiscoveryService(context.app.get(ModulesContainer));
    const scanner = new MetadataScanner();
    const found: string[] = [];
    for (const wrapper of discovery.getControllers()) {
      const { instance, metatype } = wrapper;
      if (!instance || !metatype) continue;
      const prototype = Object.getPrototypeOf(instance);
      for (const method of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[method] as object;
        const required: string[] | undefined =
          Reflect.getMetadata(REQUIRED_FEATURE, handler) ??
          Reflect.getMetadata(REQUIRED_FEATURE, metatype);
        const permissions: string[] =
          Reflect.getMetadata('permissions', handler) ??
          Reflect.getMetadata('permissions', metatype) ??
          [];
        void GUARDS_METADATA;
        if (!required) continue;
        for (const action of permissions) {
          if (
            !/^(online_store|messaging|campaigns|promotions)\./.test(action)
          ) {
            continue;
          }
          const groups = requiredFeatureGroups(action);
          // the route's feature must be one of those the permission itself lists (any-of), else a shop could hold the
          // permission and still be refused by the feature guard
          const own = groups[0] ?? [];
          if (!own.some((f) => required.includes(f))) {
            found.push(`${metatype.name}.${method}: ${action}`);
          }
        }
      }
    }
    expect(found).toEqual([]);
  });
});
