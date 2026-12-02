import { Controller, Get, UseGuards } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  DiscoveryService,
  MetadataScanner,
  ModulesContainer,
} from '@nestjs/core';
import { ClientAuthGuard } from '../../src/auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../src/auth/guards/permissions.guard';
import { FeatureGuard } from '../../src/common/features/feature.guard';
import { REQUIRED_FEATURE } from '../../src/common/features/feature-metadata';
import { FEATURE_KEYS } from '../../src/common/features/feature-keys';
import { RequireFeature } from '../../src/common/features/require-feature.decorator';
import {
  GroupPermission,
  PERMISSION_CATALOG,
} from '../../src/common/features/permission-catalog';
import { HasPermissions } from '../../src/decorators/hasPermissions.decorator';
import { ConsumerPermission } from '../../src/auth/enums/consumerPermissions.enum';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';
import { createAdmin, createTenant, seedPermissionCatalog } from '../factories';

/** A route that exists only here: a store route behind the feature and its dotted permission. */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@Controller('consumer/test-probe')
class ProbeController {
  @RequireFeature(FEATURE_KEYS.onlineStore)
  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('store')
  store() {
    return { ok: true };
  }

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('permission-only')
  permissionOnly() {
    return { ok: true };
  }
}

describe('features over HTTP', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let tenant: Awaited<ReturnType<typeof createTenant>>;
  let superAdmin: Awaited<ReturnType<typeof createAdmin>>;
  let readOnlyAdmin: Awaited<ReturnType<typeof createAdmin>>;
  let storePlanId: number;
  const permissionId = async (action: string) =>
    (await db.permission.findUniqueOrThrow({ where: { action } })).id;

  beforeAll(async () => {
    context = await createTestApp({ controllers: [ProbeController] });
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
    readOnlyAdmin = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    const plan = await db.plan.create({
      data: {
        name: 'Store plan',
        price: 10,
        permissions: {
          create: await Promise.all(
            ['users', 'sales', 'online_store.view', 'online_store.orders'].map(
              async (action) => ({ permission_id: await permissionId(action) }),
            ),
          ),
        },
        features: {
          create: [
            { feature_key: FEATURE_KEYS.onlineStore },
            { feature_key: FEATURE_KEYS.onlineStoreProducts, limit_value: 500 },
          ],
        },
      },
    });
    storePlanId = plan.id;
    await context.moduleRef
      .get(
        (await import('../../src/admin/consumer/services/consumer.service'))
          .ConsumerService,
        { strict: false },
      )
      .update(tenant.consumer.id, { plan_id: plan.id });
    await context.app
      .get(
        (await import('../../src/common/features/feature-cache')).FEATURE_CACHE,
        { strict: false },
      )
      .clear();
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  const asUser = async (permissions: string[]) =>
    api(context.app).as(await tenant.user(permissions as ConsumerPermission[]));
  const asAdmin = (admin = superAdmin) => api(context.app).asAdmin(admin);
  const forbiddenPlan = () => ({
    statusCode: 403,
    message: "Your plan doesn't include Online Store.",
    error: 'Forbidden',
  });

  it('[BE-FEAT-030] GET /consumer/features returns the signed-in shop’s effective features with label and limit; anonymous is 401; each shop sees its own', async () => {
    const session = await asUser([]);
    const response = await session.get('/consumer/features');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      features: [
        { key: 'online_store', label: 'Online Store', limit: null },
        {
          key: 'online_store.products',
          label: 'Online Store products',
          limit: 500,
        },
      ],
    });
    expect(
      (await api(context.app).anonymous().get('/consumer/features')).status,
    ).toBe(401);

    const other = await createTenant(db, { maxBranches: 1 });
    const none = await api(context.app)
      .as(await other.user([]))
      .get('/consumer/features');
    expect(none.body).toEqual({ features: [] });
  });

  it('[BE-FEAT-031] a route behind @RequireFeature and a dotted permission works with both, with a 403 plan message without the feature, even on a token issued before the feature went away', async () => {
    const session = await asUser(['online_store.view']);
    const ok = await session.get('/consumer/test-probe/store');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true });

    // the super-admin switches the feature off for this shop; the same token is refused at once
    const off = await asAdmin().put(
      `/admin/consumers/${tenant.consumer.id}/feature-overrides/online_store`,
      { enabled: false, reason: 'Unpaid' },
    );
    expect(off.status).toBe(200);
    const refused = await session.get('/consumer/test-probe/store');
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual(forbiddenPlan());

    // and the permission left the shop's roles with the feature
    expect(
      await db.rolePermission.count({
        where: {
          role: { consumer_id: tenant.consumer.id },
          permission: { feature_key: 'online_store' },
        },
      }),
    ).toBe(0);
    const features = await session.get('/consumer/features');
    expect(features.body.features.map((f: any) => f.key)).toEqual([
      'online_store.products',
    ]);
  });

  it('[BE-FEAT-032] dotted permission keys flow through the login-token path and PermissionsGuard: without the key a shop with the feature is still 403 Forbidden resource', async () => {
    const without = await asUser([ConsumerPermission.sales]);
    const response = await without.get('/consumer/test-probe/store');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      statusCode: 403,
      message: 'Forbidden resource',
    });
    const withKey = await asUser(['online_store.view']);
    expect(
      (await withKey.get('/consumer/test-probe/permission-only')).status,
    ).toBe(200);
    expect(
      (await without.get('/consumer/test-probe/permission-only')).status,
    ).toBe(403);
  });

  it('[BE-FEAT-033] every route marked @RequireFeature lists FeatureGuard after ClientAuthGuard and before PermissionsGuard (a forgotten guard would make the feature check silent)', () => {
    const discovery = new DiscoveryService(context.app.get(ModulesContainer));
    const scanner = new MetadataScanner();
    const names = (value: unknown[]) =>
      value.map((g) => (typeof g === 'function' ? g.name : String(g)));
    let checked = 0;
    for (const wrapper of discovery.getControllers()) {
      const { instance, metatype } = wrapper;
      if (!instance || !metatype) continue;
      const classGuards = names(
        Reflect.getMetadata(GUARDS_METADATA, metatype) ?? [],
      );
      const prototype = Object.getPrototypeOf(instance);
      for (const method of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[method] as object;
        const required =
          Reflect.getMetadata(REQUIRED_FEATURE, handler) ??
          Reflect.getMetadata(REQUIRED_FEATURE, metatype);
        if (!required) continue;
        checked++;
        const guards = [
          ...classGuards,
          ...names(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []),
        ];
        const auth = guards.indexOf('ClientAuthGuard');
        const feature = guards.indexOf('FeatureGuard');
        const permission = guards.indexOf('PermissionsGuard');
        expect({ route: `${metatype.name}.${method}`, auth, feature }).toEqual({
          route: `${metatype.name}.${method}`,
          auth: expect.any(Number),
          feature: expect.any(Number),
        });
        expect(auth).toBeGreaterThanOrEqual(0);
        expect(feature).toBeGreaterThan(auth);
        if (permission >= 0) expect(feature).toBeLessThan(permission);
      }
    }
    expect(checked).toBeGreaterThanOrEqual(1);
  });

  it('[BE-FEAT-034] the role editor endpoint lists grouped, labelled permissions and leaves out those whose feature the shop lacks', async () => {
    const session = await asUser([ConsumerPermission.users]);
    const response = await session.get('/consumer/users/plan-permissions');
    expect(response.status).toBe(200);
    const actions = response.body.map((o: any) => o.action);
    expect(actions).toEqual([
      'users',
      'sales',
      'online_store.view',
      'online_store.orders',
    ]);
    expect(response.body[2]).toMatchObject({
      label: 'online_store.view',
      module: 'ONLINE_STORE',
      title: 'View Online Store',
      feature_key: 'online_store',
    });
    // a permission outside the plan cannot be given to a role
    const outside = await permissionId('online_store.secrets');
    const refused = await session.post('/consumer/users/roles', {
      name: 'Sneaky',
      permission_ids: [outside],
    });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(
      'One or more permissions are not included in your plan',
    );
  });

  describe('super-admin API', () => {
    it('[BE-FEAT-035] GET /admin/plans/features lists the registry and GET /admin/plans/permissions carries group, label and feature', async () => {
      const features = await asAdmin().get('/admin/plans/features');
      expect(features.status).toBe(200);
      expect(features.body.map((f: any) => f.key)).toContain(
        'messaging.monthly_free_credit',
      );
      expect(
        features.body.find((f: any) => f.key === 'online_store.products')
          .limitLabel,
      ).toBeTruthy();
      const permissions = await asAdmin().get('/admin/plans/permissions');
      expect(permissions.status).toBe(200);
      expect(permissions.body).toHaveLength(
        Math.max(PERMISSION_CATALOG.length, permissions.body.length),
      );
      expect(
        permissions.body.find((p: any) => p.action === 'campaigns.send'),
      ).toMatchObject({
        module: 'CAMPAIGNS',
        label: 'Send campaigns',
        feature_key: 'campaigns',
      });
      expect(
        permissions.body.find((p: any) => p.action === 'sales'),
      ).toMatchObject({ module: 'POS', label: 'Sales', feature_key: null });
      expect(permissions.body.map((p: any) => p.action)).not.toContain(
        'campaigns.approve',
      );
      const noPlans = await asAdmin(readOnlyAdmin).get('/admin/plans/features');
      expect(noPlans.status).toBe(403);
    });

    it('[BE-FEAT-036] plans are created and edited with features over HTTP; bad input is a readable 400 with the error contract shape', async () => {
      const created = await asAdmin().post('/admin/plans', {
        name: 'Gold',
        price: 120,
        permission_ids: [
          await permissionId('sales'),
          await permissionId('campaigns.view'),
          await permissionId('campaigns.send'),
        ],
        features: [
          { key: 'campaigns' },
          { key: 'messaging.sms' },
          { key: 'messaging.monthly_free_credit', limit: 100 },
        ],
      });
      expect(created.status).toBe(201);
      const fetched = await asAdmin().get('/admin/plans');
      const gold = fetched.body.find((p: any) => p.name === 'Gold');
      expect(
        gold.features.map((f: any) => [f.feature_key, f.limit_value]),
      ).toEqual([
        ['campaigns', null],
        ['messaging.sms', null],
        ['messaging.monthly_free_credit', 100],
      ]);

      const patched = await asAdmin().patch(`/admin/plans/${gold.id}`, {
        features: [{ key: 'campaigns' }, { key: 'messaging.sms' }],
        permission_ids: [
          await permissionId('sales'),
          await permissionId('campaigns.view'),
          await permissionId('campaigns.send'),
        ],
      });
      expect(patched.status).toBe(200);
      expect(
        await db.planFeature.findMany({ where: { plan_id: gold.id } }),
      ).toHaveLength(2);

      const unknown = await asAdmin().patch(`/admin/plans/${gold.id}`, {
        features: [{ key: 'flying_cars' }],
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body).toEqual({
        statusCode: 400,
        message: 'Unknown feature "flying_cars".',
        error: 'Bad Request',
      });
      const negative = await asAdmin().patch(`/admin/plans/${gold.id}`, {
        features: [{ key: 'campaigns', limit: -1 }],
      });
      expect(negative.status).toBe(400);
      expect(typeof negative.body.message).toBe('string');
      expect(negative.body.errors?.[0]?.field).toBe('features.0.limit');
      const needs = await asAdmin().patch(`/admin/plans/${gold.id}`, {
        features: [],
      });
      expect(needs.status).toBe(400);
      expect(needs.body.message).toMatch(
        /^The permission "(View|Send) campaigns" needs the feature "Campaigns", which this plan does not include\.$/,
      );
      expect(
        (
          await asAdmin(readOnlyAdmin).patch(`/admin/plans/${gold.id}`, {
            features: [],
          })
        ).status,
      ).toBe(403);
    });

    it('[BE-FEAT-037] shop overrides over HTTP: list, save, replace, remove; the right admin permission is needed for each and the shop must exist', async () => {
      const base = `/admin/consumers/${tenant.consumer.id}/feature-overrides`;
      const empty = await asAdmin().get(base);
      expect(empty.status).toBe(200);
      expect(empty.body.overrides).toEqual([]);
      expect(empty.body.plan).toEqual({
        id: storePlanId,
        name: 'Store plan',
        features: [
          { key: 'online_store', limit: null },
          { key: 'online_store.products', limit: 500 },
        ],
      });
      expect(empty.body.effective.map((f: any) => f.key)).toEqual([
        'online_store',
        'online_store.products',
      ]);

      const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const saved = await asAdmin().put(`${base}/messaging.sms`, {
        enabled: true,
        expires_at: future,
        reason: 'Trial',
      });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({
        feature_key: 'messaging.sms',
        enabled: true,
        reason: 'Trial',
        granted_by_id: superAdmin.id,
      });
      const listed = await asAdmin(readOnlyAdmin).get(base);
      expect(listed.status).toBe(200);
      expect(listed.body.overrides).toHaveLength(1);
      expect(listed.body.overrides[0].granted_by).toMatchObject({
        id: superAdmin.id,
      });
      expect(
        (await (await asUser([])).get('/consumer/features')).body.features.map(
          (f: any) => f.key,
        ),
      ).toContain('messaging.sms');

      expect(
        (
          await asAdmin(readOnlyAdmin).put(`${base}/messaging.sms`, {
            enabled: false,
          })
        ).status,
      ).toBe(403);
      expect(
        (await asAdmin(readOnlyAdmin).delete(`${base}/messaging.sms`)).status,
      ).toBe(403);

      const past = await asAdmin().put(`${base}/messaging.sms`, {
        enabled: true,
        expires_at: new Date(Date.now() - 1000).toISOString(),
      });
      expect(past.status).toBe(400);
      expect(past.body.message).toBe('The expiry date must be in the future.');
      const missing = await asAdmin().put(`${base}/messaging.sms`, {});
      expect(missing.status).toBe(400);
      expect(missing.body.errors?.[0]?.field).toBe('enabled');
      expect(
        (
          await asAdmin().put(
            `/admin/consumers/999999/feature-overrides/messaging.sms`,
            { enabled: true },
          )
        ).status,
      ).toBe(404);

      const removed = await asAdmin().delete(`${base}/messaging.sms`);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ success: true });
      expect((await asAdmin().delete(`${base}/messaging.sms`)).status).toBe(
        404,
      );
      expect(
        (await (await asUser([])).get('/consumer/features')).body.features.map(
          (f: any) => f.key,
        ),
      ).not.toContain('messaging.sms');
      void storePlanId;
    });
  });
});
