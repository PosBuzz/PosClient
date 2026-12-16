import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { getPrisma, disconnect, resetDb } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { createTenant, seedPermissionCatalog } from '../factories';
import { ALL_FEATURE_KEYS } from '../../src/common/features/feature-keys';
import { PERMISSION_CATALOG } from '../../src/common/features/permission-catalog';

/** Features a later migration brought (each has its own test): the Enterprise migration of 29 Nov could not list them */
const ADDED_LATER = ['messaging.monthly_email_allowance'];
const FEATURES_OF_THE_ENTERPRISE_MIGRATION = ALL_FEATURE_KEYS.filter(
  (key) => !ADDED_LATER.includes(key),
);

const MIGRATIONS = join(__dirname, '../../prisma/migrations');
const read = (folder: string) =>
  readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8');

/** Runs a migration's statements one by one (comments stripped); `skip` leaves out statements the test database already has. */
async function run(
  db: PrismaClient,
  folder: string,
  skip: (statement: string) => boolean = () => false,
) {
  const statements = read(folder)
    .replace(/--.*$/gm, '')
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter(Boolean)
    .filter((statement) => !skip(statement));
  for (const statement of statements) await db.$executeRawUnsafe(statement);
  return statements.length;
}

describe('data migrations of the plan features work (real database, seeded like production)', () => {
  const db = getPrisma();
  beforeEach(async () => {
    await resetDb();
  });
  afterAll(async () => {
    await disconnect();
  });

  /** Permissions of D-110 and later: the Enterprise migration of the plan features (older) did not know them */
  const ADDED_LATER = [
    'online_store.orders.view',
    'online_store.payments.view',
    'online_store.payments.refund',
    'online_store.messages.sms',
    'online_store.messages.email',
    'campaigns.send_email',
  ];
  const NEW_GROUP_ACTIONS = PERMISSION_CATALOG.filter(
    (p) => p.module !== 'POS' && !ADDED_LATER.includes(p.action),
  ).map((p) => p.action);
  const idsOf = async (actions: string[]) =>
    (await db.permission.findMany({ where: { action: { in: actions } } })).map(
      (p) => p.id,
    );
  const actionsOfRole = async (roleId: number) =>
    (
      await db.rolePermission.findMany({
        where: { role_id: roleId },
        include: { permission: true },
      })
    )
      .map((r) => r.permission.action)
      .sort();
  const counts = async () => ({
    features: await db.planFeature.count(),
    planPermissions: await db.planPermission.count(),
    rolePermissions: await db.rolePermission.count(),
  });
  const ENTERPRISE = '20261129220000_enterprise_plan_gets_every_feature';
  const ANY_OF = '20261129210000_permission_any_feature_drop_two_factor_manage';

  /** The production shape: POS permissions on every plan, the new groups in the catalogue but on no plan */
  async function productionLikeShops() {
    await seedPermissionCatalog(db);
    const enterprise = await createTenant(db);
    await db.plan.update({
      where: { id: enterprise.plan.id },
      data: { name: 'Enterprise' },
    });
    const second = await createTenant(db);
    await db.consumer.update({
      where: { id: second.consumer.id },
      data: { plan_id: enterprise.plan.id },
    });
    const secondAdmin = second.adminRole;
    const secondStaff = await db.role.create({
      data: { consumer_id: second.consumer.id, name: 'Staff' },
    });
    const gold = await createTenant(db);
    await db.plan.update({
      where: { id: gold.plan.id },
      data: { name: 'Gold' },
    });
    return { enterprise, second, secondAdmin, secondStaff, gold };
  }

  it('[BE-MIG-001] Enterprise gets every feature (unlimited) and every new-group permission, its shops’ Admin roles receive them, other plans and non-admin roles are untouched', async () => {
    const { enterprise, second, secondAdmin, secondStaff, gold } =
      await productionLikeShops();
    const goldBefore = {
      permissions: await actionsOfRole(gold.adminRole.id),
      features: await db.planFeature.count({
        where: { plan_id: gold.plan.id },
      }),
    };
    await run(db, ENTERPRISE);

    const features = await db.planFeature.findMany({
      where: { plan_id: enterprise.plan.id },
    });
    expect(features.map((f) => f.feature_key).sort()).toEqual(
      [...FEATURES_OF_THE_ENTERPRISE_MIGRATION].sort(),
    );
    expect(features.every((f) => f.limit_value === null)).toBe(true);

    const planActions = (
      await db.planPermission.findMany({
        where: { plan_id: enterprise.plan.id },
        include: { permission: true },
      })
    ).map((p) => p.permission.action);
    expect(NEW_GROUP_ACTIONS.every((a) => planActions.includes(a))).toBe(true);

    for (const roleId of [enterprise.adminRole.id, secondAdmin.id]) {
      const held = await actionsOfRole(roleId);
      expect(NEW_GROUP_ACTIONS.every((a) => held.includes(a))).toBe(true);
    }
    // a non-admin role never receives permissions from a plan migration
    expect(await actionsOfRole(secondStaff.id)).toEqual([]);
    // another plan and its shop are not touched
    expect(await actionsOfRole(gold.adminRole.id)).toEqual(
      goldBefore.permissions,
    );
    expect(
      await db.planFeature.count({ where: { plan_id: gold.plan.id } }),
    ).toBe(goldBefore.features);
    expect(second.consumer.id).not.toBe(enterprise.consumer.id);
    // INV-23 holds: every permission an Enterprise role has is allowed by its plan features
    expect((await findViolations(db)).filter((v) => v.id === 'INV-23')).toEqual(
      [],
    );
  });

  it('[BE-MIG-002] the Enterprise migration is idempotent and keeps what the operator already set: a second run changes nothing, an existing feature row keeps its limit', async () => {
    const { enterprise } = await productionLikeShops();
    await db.planFeature.create({
      data: {
        plan_id: enterprise.plan.id,
        feature_key: 'online_store.products',
        limit_value: 250,
      },
    });
    await run(db, ENTERPRISE);
    const afterFirst = await counts();
    expect(afterFirst.features).toBe(
      FEATURES_OF_THE_ENTERPRISE_MIGRATION.length,
    );
    await run(db, ENTERPRISE);
    expect(await counts()).toEqual(afterFirst);
    const row = await db.planFeature.findUniqueOrThrow({
      where: {
        plan_id_feature_key: {
          plan_id: enterprise.plan.id,
          feature_key: 'online_store.products',
        },
      },
    });
    expect(row.limit_value).toBe(250);
  });

  it('[BE-MIG-003] without a plan named Enterprise the migration changes nothing at all (a plan named like it in another case does not count)', async () => {
    const { enterprise } = await productionLikeShops();
    await db.plan.update({
      where: { id: enterprise.plan.id },
      data: { name: 'enterprise' },
    });
    const before = await counts();
    expect(await run(db, ENTERPRISE)).toBe(3);
    expect(await counts()).toEqual(before);
  });

  it('[BE-MIG-004] a shop whose feature an unexpired override switched off does not get that feature’s permissions; an expired override does not matter; an any-of permission needs one feature left', async () => {
    const { enterprise, second, secondAdmin } = await productionLikeShops();
    const future = new Date(Date.now() + 86_400_000);
    const past = new Date(Date.now() - 86_400_000);
    await db.consumerFeatureOverride.createMany({
      data: [
        // switched off for good: no Online Store permissions on the second shop's Admin role
        {
          consumer_id: second.consumer.id,
          feature_key: 'online_store',
          enabled: false,
          expires_at: future,
        },
        // SMS off, email still on: messaging permissions are still allowed (any-of)
        {
          consumer_id: second.consumer.id,
          feature_key: 'messaging.sms',
          enabled: false,
        },
        // expired switch-off: ignored
        {
          consumer_id: second.consumer.id,
          feature_key: 'campaigns',
          enabled: false,
          expires_at: past,
        },
      ],
    });
    await run(db, ENTERPRISE);
    // Only what this (older) migration knew: the keys of D-110 live in a test database that has them already
    const held = (await actionsOfRole(secondAdmin.id)).filter(
      (a) => !ADDED_LATER.includes(a),
    );
    expect(held.filter((a) => a.startsWith('online_store.'))).toEqual([]);
    expect(held.filter((a) => a.startsWith('messaging.'))).toHaveLength(5);
    expect(held.filter((a) => a.startsWith('campaigns.'))).toHaveLength(3);
    // the shop on the same plan without overrides gets everything
    expect(
      (await actionsOfRole(enterprise.adminRole.id)).length,
    ).toBeGreaterThan(held.length);
    expect((await findViolations(db)).filter((v) => v.id === 'INV-23')).toEqual(
      [],
    );
  });

  it('[BE-MIG-005] the Enterprise migration lists exactly the registered features, inserts only, and never touches the POS permissions', () => {
    const sql = read(ENTERPRISE).replace(/--.*$/gm, '');
    const listed = [...sql.matchAll(/^\s*\('([a-z_.]+)'\),?$/gm)].map(
      (m) => m[1],
    );
    expect(listed.sort()).toEqual(
      [...FEATURES_OF_THE_ENTERPRISE_MIGRATION].sort(),
    );
    expect(sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|UPDATE)\b/i);
    expect(sql.match(/ON CONFLICT/g)).toHaveLength(3);
    expect(sql).toContain(`"module" <> 'POS'`);
  });

  /** The any-of / two-step migration, run on top of a database that already has the new column (the test database was migrated). */
  const skipAlter = (statement: string) => statement.startsWith('ALTER TABLE');
  const holdsTwoFactor = async () =>
    db.permission.findUnique({
      where: { action: 'security.two_factor.manage' },
    });

  it('[BE-MIG-006] security.two_factor.manage is removed, with the plan links, when no role holds it; the messaging permissions get the email alternative', async () => {
    await seedPermissionCatalog(db);
    const legacy = await db.permission.create({
      data: {
        action: 'security.two_factor.manage',
        module: 'SECURITY',
        label: 'Manage two-step login',
        feature_key: 'security.two_factor',
      },
    });
    const tenant = await createTenant(db);
    await db.planPermission.create({
      data: { plan_id: tenant.plan.id, permission_id: legacy.id },
    });
    await db.permission.updateMany({ data: { alt_feature_keys: [] } });

    await run(db, ANY_OF, skipAlter);
    expect(await holdsTwoFactor()).toBeNull();
    expect(
      await db.planPermission.count({ where: { permission_id: legacy.id } }),
    ).toBe(0);
    // the shop's other permissions are untouched
    expect((await actionsOfRole(tenant.adminRole.id)).length).toBeGreaterThan(
      10,
    );
    const messaging = await db.permission.findMany({
      where: { action: { startsWith: 'messaging.' } },
    });
    expect(messaging).toHaveLength(5);
    expect(
      messaging.every((p) => p.alt_feature_keys.join() === 'messaging.email'),
    ).toBe(true);
    const others = await db.permission.findMany({
      where: { action: { not: { startsWith: 'messaging.' } } },
    });
    expect(others.every((p) => p.alt_feature_keys.length === 0)).toBe(true);

    // idempotent
    const before = await db.permission.count();
    await run(db, ANY_OF, skipAlter);
    expect(await db.permission.count()).toBe(before);
  });

  it('[BE-MIG-007] a role that holds security.two_factor.manage keeps it (and the plan link): the migration only removes an unused row', async () => {
    await seedPermissionCatalog(db);
    const legacy = await db.permission.create({
      data: {
        action: 'security.two_factor.manage',
        module: 'SECURITY',
        label: 'Manage two-step login',
        feature_key: 'security.two_factor',
      },
    });
    const tenant = await createTenant(db);
    await db.rolePermission.create({
      data: { role_id: tenant.adminRole.id, permission_id: legacy.id },
    });
    await db.planPermission.create({
      data: { plan_id: tenant.plan.id, permission_id: legacy.id },
    });
    await run(db, ANY_OF, skipAlter);
    expect(await holdsTwoFactor()).not.toBeNull();
    expect(
      await db.rolePermission.count({ where: { permission_id: legacy.id } }),
    ).toBe(1);
    expect(
      await db.planPermission.count({ where: { permission_id: legacy.id } }),
    ).toBe(1);
    void idsOf;
  });

  // ------------------------------------------------------------------ D-110

  const SPLIT = '20261210100000_split_store_permissions';
  const NEW = [
    'promotions.view',
    'promotions.manage',
    'online_store.orders.view',
    'online_store.payments.view',
    'online_store.payments.refund',
    'online_store.messages.sms',
    'online_store.messages.email',
    'campaigns.send_email',
  ];

  /**
   * Shops as production has them the day before D-110: the new permission rows exist (the migration's first statement
   * inserted them) but no plan and no role holds one. Every role holds only keys of its shop's plan (INV-23).
   */
  async function dayBefore() {
    await seedPermissionCatalog(db);
    const by = async (actions: string[]) => ({
      create: (await idsOf(actions)).map((permission_id) => ({
        permission_id,
      })),
    });
    const OLD_STORE = [
      'sales',
      'online_store.view',
      'online_store.orders',
      'online_store.payments',
      'online_store.seo',
    ];
    const shop = async (
      name: string,
      planActions: string[],
      features: string[],
    ) => {
      const tenant = await createTenant(db);
      const plan = await db.plan.create({
        data: {
          name,
          price: 10,
          permissions: await by(planActions),
          features: {
            create: features.map((feature_key) => ({ feature_key })),
          },
        },
      });
      await db.consumer.update({
        where: { id: tenant.consumer.id },
        data: { plan_id: plan.id },
      });
      // the tenant's own Admin role holds what the plan holds
      await db.rolePermission.deleteMany({
        where: { role_id: tenant.adminRole.id },
      });
      await db.rolePermission.createMany({
        data: (await idsOf(planActions)).map((permission_id) => ({
          role_id: tenant.adminRole.id,
          permission_id,
        })),
      });
      const role = async (roleName: string, actions: string[]) =>
        db.role.create({
          data: {
            consumer_id: tenant.consumer.id,
            name: roleName,
            permissions: await by(actions),
          },
        });
      return { tenant, plan, role };
    };
    const store = await shop('Store plan', OLD_STORE, ['online_store']);
    const roles = {
      cashier: await store.role('Cashier', ['sales']),
      handler: await store.role('Order handler', [
        'sales',
        'online_store.view',
        'online_store.orders',
      ]),
      payments: await store.role('Payments', [
        'online_store.view',
        'online_store.payments',
      ]),
      both: await store.role('Both', [
        'sales',
        'online_store.orders',
        'online_store.payments',
      ]),
      seo: await store.role('SEO', ['online_store.view', 'online_store.seo']),
      viewer: await store.role('Viewer', ['online_store.view']),
    };
    const pos = await shop('POS plan', ['sales'], []);
    const posCashier = await pos.role('Cashier', ['sales']);
    const noInventory = await shop('Plain plan', [], []);
    // a shop on the store plan whose Online Store was switched off by an override (INV-23: gated keys are not allowed)
    const off = await shop('Override plan', OLD_STORE, ['online_store']);
    await db.consumerFeatureOverride.create({
      data: {
        consumer_id: off.tenant.consumer.id,
        feature_key: 'online_store',
        enabled: false,
        expires_at: new Date(Date.now() + 86_400_000),
      },
    });
    await db.rolePermission.deleteMany({
      where: {
        role: { consumer_id: off.tenant.consumer.id },
        permission: { feature_key: 'online_store' },
      },
    });
    const offCashier = await off.role('Cashier', ['sales']);
    return { store, roles, pos, posCashier, noInventory, off, offCashier };
  }
  const held = async (roleId: number) =>
    (await actionsOfRole(roleId)).filter((a) => NEW.includes(a));
  const planHeld = async (planId: number) =>
    (
      await db.planPermission.findMany({
        where: { plan_id: planId },
        include: { permission: true },
      })
    )
      .map((p) => p.permission.action)
      .filter((a) => NEW.includes(a))
      .sort();

  it('[BE-MIG-010] nobody loses access (the matrix): a role that held an old key receives the new keys that keep what it could do, and a role that held none receives none', async () => {
    const s = await dayBefore();
    await run(db, SPLIT);

    // Sales alone: promotions (the whole screen, as before) and, in a shop with the Online Store, seeing web orders
    expect(await held(s.roles.cashier.id)).toEqual(
      [
        'promotions.manage',
        'promotions.view',
        'online_store.orders.view',
      ].sort(),
    );
    // Orders: seeing and managing, and the payment window they used to open
    expect(await held(s.roles.handler.id)).toEqual(
      [
        'promotions.manage',
        'promotions.view',
        'online_store.orders.view',
        'online_store.payments.view',
      ].sort(),
    );
    // Payments: the Payments screen, and refunds, which online_store.payments used to allow
    expect(await held(s.roles.payments.id)).toEqual(
      ['online_store.payments.refund', 'online_store.payments.view'].sort(),
    );
    expect(await held(s.roles.both.id)).toEqual(
      [
        'promotions.manage',
        'promotions.view',
        'online_store.orders.view',
        'online_store.payments.view',
        'online_store.payments.refund',
      ].sort(),
    );
    // SEO and View: nothing new is needed, SEO stays readable with View
    expect(await held(s.roles.seo.id)).toEqual([]);
    expect(await held(s.roles.viewer.id)).toEqual([]);
  });

  it('[BE-MIG-011] plans receive the same keys as their roles: only those whose feature the plan has, and the Enterprise plan every new key', async () => {
    const s = await dayBefore();
    await run(db, SPLIT);
    expect(await planHeld(s.store.plan.id)).toEqual(
      [
        'promotions.view',
        'promotions.manage',
        'online_store.orders.view',
        'online_store.payments.view',
        'online_store.payments.refund',
      ].sort(),
    );
    // a plan with Sales and no Online Store: promotions only, no web-order keys it could not use
    expect(await planHeld(s.pos.plan.id)).toEqual([
      'promotions.manage',
      'promotions.view',
    ]);
    expect(await held(s.posCashier.id)).toEqual([
      'promotions.manage',
      'promotions.view',
    ]);
    // a plan without Sales or any old key gets nothing
    expect(await planHeld(s.noInventory.plan.id)).toEqual([]);
    // Enterprise
    await db.plan.update({
      where: { id: s.noInventory.plan.id },
      data: { name: 'Enterprise' },
    });
    await run(db, SPLIT);
    expect(await planHeld(s.noInventory.plan.id)).toEqual([...NEW].sort());
  });

  it('[BE-MIG-012] a shop whose Online Store an unexpired override switched off gets no gated key (INV-23 holds), but its promotions keep working', async () => {
    const s = await dayBefore();
    await run(db, SPLIT);
    expect(await held(s.offCashier.id)).toEqual([
      'promotions.manage',
      'promotions.view',
    ]);
    expect((await findViolations(db)).filter((v) => v.id === 'INV-23')).toEqual(
      [],
    );
  });

  it('[BE-MIG-013] Admin roles hold every new key their plan has, including the ones with no old key behind them', async () => {
    const s = await dayBefore();
    // the plan editor had added the new permissions to the store plan by hand
    await db.planFeature.createMany({
      data: [{ plan_id: s.store.plan.id, feature_key: 'messaging.sms' }],
    });
    await db.planPermission.createMany({
      data: (await idsOf(['online_store.messages.sms'])).map(
        (permission_id) => ({
          plan_id: s.store.plan.id,
          permission_id,
        }),
      ),
    });
    await run(db, SPLIT);
    const admin = await held(s.store.tenant.adminRole.id);
    expect(admin).toEqual(
      [
        'promotions.view',
        'promotions.manage',
        'online_store.orders.view',
        'online_store.payments.view',
        'online_store.payments.refund',
        'online_store.messages.sms',
      ].sort(),
    );
    // not given: email switches and email campaigns (the plan has neither the permission nor the feature)
    expect(admin).not.toContain('online_store.messages.email');
    expect(admin).not.toContain('campaigns.send_email');
    expect((await findViolations(db)).filter((v) => v.id === 'INV-23')).toEqual(
      [],
    );
  });

  it('[BE-MIG-014] the migration is idempotent and only adds: a second run changes nothing, and no existing role or plan row is removed', async () => {
    const s = await dayBefore();
    const before = {
      roles: await db.rolePermission.findMany({
        select: { role_id: true, permission_id: true },
      }),
      plans: await db.planPermission.findMany({
        select: { plan_id: true, permission_id: true },
      }),
    };
    await run(db, SPLIT);
    const first = await counts();
    await run(db, SPLIT);
    expect(await counts()).toEqual(first);
    const after = {
      roles: await db.rolePermission.findMany({
        select: { role_id: true, permission_id: true },
      }),
      plans: await db.planPermission.findMany({
        select: { plan_id: true, permission_id: true },
      }),
    };
    const key = (r: Record<string, number>) => Object.values(r).join(':');
    for (const row of before.roles) {
      expect(after.roles.map(key)).toContain(key(row));
    }
    for (const row of before.plans) {
      expect(after.plans.map(key)).toContain(key(row));
    }
    expect(s.roles.cashier.id).toBeGreaterThan(0);
  });

  it('[BE-MIG-015] the permissions that gate messages and email campaigns reach no existing role by themselves: those features are new, nothing was sent before', async () => {
    const s = await dayBefore();
    await run(db, SPLIT);
    for (const role of Object.values(s.roles)) {
      const all = await actionsOfRole(role.id);
      for (const key of [
        'online_store.messages.sms',
        'online_store.messages.email',
        'campaigns.send_email',
      ]) {
        expect(all).not.toContain(key);
      }
    }
  });

  it('[BE-MIG-016] the email allowance migration gives Enterprise the feature with no limit, adds nothing to any other plan (so no limit), is idempotent and keeps a limit the operator set', async () => {
    const { enterprise, gold } = await productionLikeShops();
    const folder = '20261220100000_email_allowance';
    const key = 'messaging.monthly_email_allowance';
    const rowsOf = (planId: number) =>
      db.planFeature.findMany({ where: { plan_id: planId, feature_key: key } });
    const goldBefore = await db.planFeature.count({
      where: { plan_id: gold.plan.id },
    });
    await run(db, folder);
    const first = await rowsOf(enterprise.plan.id);
    expect(first).toHaveLength(1);
    expect(first[0].limit_value).toBeNull();
    expect(await rowsOf(gold.plan.id)).toEqual([]);
    expect(
      await db.planFeature.count({ where: { plan_id: gold.plan.id } }),
    ).toBe(goldBefore);
    await run(db, folder);
    expect(await rowsOf(enterprise.plan.id)).toHaveLength(1);
    await db.planFeature.update({
      where: { id: first[0].id },
      data: { limit_value: 5000 },
    });
    await run(db, folder);
    expect((await rowsOf(enterprise.plan.id))[0].limit_value).toBe(5000);
  });

  it('[BE-MIG-017] the custom domains migration (D-136) takes the feature off Enterprise only when no shop on it has an own address, never touches other plans, and is idempotent', async () => {
    const { enterprise, second, gold } = await productionLikeShops();
    const folder = '20261230110000_custom_domains_off_by_default';
    const key = 'online_store.custom_domains';
    const has = async (planId: number) =>
      (await db.planFeature.count({
        where: { plan_id: planId, feature_key: key },
      })) === 1;
    for (const plan of [enterprise.plan.id, gold.plan.id]) {
      await db.planFeature.create({
        data: { plan_id: plan, feature_key: key, limit_value: 1 },
      });
    }
    const others = await db.planFeature.count({
      where: { plan_id: enterprise.plan.id, feature_key: { not: key } },
    });
    // a shop on Enterprise with an own address keeps the feature for the whole plan
    await db.storeDomain.create({
      data: {
        consumer_id: second.consumer.id,
        hostname: 'www.keeps-its-address.test',
        kind: 'CUSTOM',
      },
    });
    await run(db, folder);
    expect(await has(enterprise.plan.id)).toBe(true);
    expect(await has(gold.plan.id)).toBe(true);
    // the free address alone does not count: with the own address gone, the feature goes
    await db.storeDomain.deleteMany({ where: { kind: 'CUSTOM' } });
    await db.storeDomain.create({
      data: {
        consumer_id: second.consumer.id,
        hostname: 'free.localhost',
        kind: 'SUBDOMAIN',
      },
    });
    await run(db, folder);
    expect(await has(enterprise.plan.id)).toBe(false);
    expect(await has(gold.plan.id)).toBe(true);
    expect(
      await db.planFeature.count({
        where: { plan_id: enterprise.plan.id, feature_key: { not: key } },
      }),
    ).toBe(others);
    await run(db, folder);
    expect(await has(enterprise.plan.id)).toBe(false);
  });
  it('[BE-MIG-018] the Enterprise custom domains migration (D-143) gives the feature to the Enterprise plan only, keeps a limit an operator set, and is idempotent', async () => {
    const { enterprise, gold } = await productionLikeShops();
    const folder = '20270101100000_custom_domains_enterprise_on';
    const key = 'online_store.custom_domains';
    const rowsOf = (planId: number) =>
      db.planFeature.findMany({ where: { plan_id: planId, feature_key: key } });
    const others = await db.planFeature.count({
      where: { plan_id: enterprise.plan.id, feature_key: { not: key } },
    });
    await run(db, folder);
    const first = await rowsOf(enterprise.plan.id);
    expect(first).toHaveLength(1);
    expect(first[0].limit_value).toBeNull();
    // another plan is not touched, and nothing else on Enterprise changed
    expect(await rowsOf(gold.plan.id)).toHaveLength(0);
    expect(
      await db.planFeature.count({
        where: { plan_id: enterprise.plan.id, feature_key: { not: key } },
      }),
    ).toBe(others);
    // running it again changes nothing, and a limit an operator set stays
    await db.planFeature.update({
      where: { id: first[0].id },
      data: { limit_value: 2 },
    });
    await run(db, folder);
    const again = await rowsOf(enterprise.plan.id);
    expect(again).toHaveLength(1);
    expect(again[0].limit_value).toBe(2);
    // the D-136 migration still takes it off when it is run (it is history; the order of the folders is what counts)
    await run(db, '20261230110000_custom_domains_off_by_default');
    expect(await rowsOf(enterprise.plan.id)).toHaveLength(0);
    await run(db, folder);
    expect(await rowsOf(enterprise.plan.id)).toHaveLength(1);
  });
});
