import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { getPrisma, disconnect, resetDb } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { createTenant, seedPermissionCatalog } from '../factories';
import { ALL_FEATURE_KEYS } from '../../src/common/features/feature-keys';
import { PERMISSION_CATALOG } from '../../src/common/features/permission-catalog';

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

  const NEW_GROUP_ACTIONS = PERMISSION_CATALOG.filter(
    (p) => p.module !== 'POS',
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
      [...ALL_FEATURE_KEYS].sort(),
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
    expect(afterFirst.features).toBe(ALL_FEATURE_KEYS.length);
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
    const held = await actionsOfRole(secondAdmin.id);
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
    expect(listed.sort()).toEqual([...ALL_FEATURE_KEYS].sort());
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
});
