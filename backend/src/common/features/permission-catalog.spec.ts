import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConsumerPermission } from 'src/auth/enums/consumerPermissions.enum';
import { ALL_FEATURE_KEYS } from './feature-keys';
import {
  GroupPermission,
  PERMISSION_CATALOG,
  PERMISSION_MODULES,
  permissionDefinition,
} from './permission-catalog';

const migration = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261129200000_plan_features_permission_groups/migration.sql',
  ),
  'utf8',
);

describe('permission catalogue', () => {
  it('[BE-PGRP-001] every existing POS permission is in the catalogue as POS with a label, and nothing else is POS', () => {
    const pos = PERMISSION_CATALOG.filter((p) => p.module === 'POS');
    expect(pos.map((p) => p.action).sort()).toEqual(
      Object.values(ConsumerPermission).sort(),
    );
    for (const p of pos) {
      expect(p.label).toBeTruthy();
      expect(p.featureKey).toBeNull();
    }
  });

  it('[BE-PGRP-002] the Online Store, Messaging, Campaigns and Security groups hold exactly the keys of the plan', () => {
    const keys = (module: string) =>
      PERMISSION_CATALOG.filter((p) => p.module === module)
        .map((p) => p.action)
        .sort();
    expect(keys('ONLINE_STORE')).toEqual(
      [
        'online_store.view',
        'online_store.storefront.edit',
        'online_store.products.edit',
        'online_store.publish',
        'online_store.seo',
        'online_store.marketing',
        'online_store.offers',
        'online_store.orders',
        'online_store.settings',
        'online_store.payments',
        'online_store.secrets',
      ].sort(),
    );
    expect(keys('MESSAGING')).toEqual(
      [
        'messaging.view',
        'messaging.send',
        'messaging.templates',
        'messaging.settings',
        'messaging.billing',
      ].sort(),
    );
    // campaigns.approve was dropped (PLAN 27.4): anyone with campaigns.send sends directly
    expect(keys('CAMPAIGNS')).toEqual(
      ['campaigns.view', 'campaigns.create', 'campaigns.send'].sort(),
    );
    expect(keys('SECURITY')).toEqual(['security.two_factor.manage']);
    expect(permissionDefinition('campaigns.approve')).toBeUndefined();
  });

  it('[BE-PGRP-003] actions are unique, every module is known, and a permission that needs a feature names a registered one', () => {
    const actions = PERMISSION_CATALOG.map((p) => p.action);
    expect(new Set(actions).size).toBe(actions.length);
    for (const p of PERMISSION_CATALOG) {
      expect(Object.keys(PERMISSION_MODULES)).toContain(p.module);
      if (p.module === 'POS') continue;
      expect(p.featureKey).not.toBeNull();
      expect(ALL_FEATURE_KEYS).toContain(p.featureKey);
      expect(p.description.length).toBeGreaterThan(10);
    }
  });

  it('[BE-PGRP-004] GroupPermission lists every dotted key of the catalogue', () => {
    expect(Object.values(GroupPermission).sort()).toEqual(
      PERMISSION_CATALOG.filter((p) => p.module !== 'POS')
        .map((p) => p.action)
        .sort(),
    );
  });

  it('[BE-PGRP-005] the migration inserts exactly the catalogue (action, group, label, feature), so the two cannot drift', () => {
    const q = (value: string | null) =>
      value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`;
    for (const p of PERMISSION_CATALOG) {
      expect(migration).toContain(
        `(${q(p.action)}, ${q(p.module)}, ${q(p.label)}, ${q(p.description)}, ${q(p.featureKey)})`,
      );
    }
    const rows = migration.match(/^ {2}\('[^']+', '/gm) ?? [];
    expect(rows).toHaveLength(PERMISSION_CATALOG.length);
  });

  it('[BE-PGRP-006] the migration only adds: no drop, delete or truncate, and no plan or role receives a permission', () => {
    // (ON DELETE CASCADE on the new tables' foreign keys is fine; a DELETE statement is not)
    expect(migration).not.toMatch(/\bDROP\b|^\s*DELETE\b|\bTRUNCATE\b/im);
    expect(migration).not.toMatch(/plan_permissions|role_permissions/);
  });
});
