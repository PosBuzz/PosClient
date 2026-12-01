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

/** Permissions the first migration creates and the second removes again (owner decision: no per-user two-step permission) */
const REMOVED_BY_LATER_MIGRATION = ['security.two_factor.manage'];

/**
 * Permissions migration 20261210100000_split_store_permissions (D-110) adds, and permissions whose label or text it rewrote.
 * The first migration inserted the others exactly as the catalogue has them.
 */
const ADDED_BY_D110 = [
  'promotions.view',
  'promotions.manage',
  'online_store.orders.view',
  'online_store.payments.view',
  'online_store.payments.refund',
  'online_store.messages.sms',
  'online_store.messages.email',
  'campaigns.send_email',
];
const REWORDED_BY_D110 = [
  'online_store.seo',
  'online_store.offers',
  'online_store.orders',
  'online_store.payments',
  'campaigns.send',
];

const migrationSplit = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261210100000_split_store_permissions/migration.sql',
  ),
  'utf8',
);

const migrationAnyOf = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261129210000_permission_any_feature_drop_two_factor_manage/migration.sql',
  ),
  'utf8',
);

const migration = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261129200000_plan_features_permission_groups/migration.sql',
  ),
  'utf8',
);

describe('permission catalogue', () => {
  it('[BE-PGRP-001] every existing POS permission is in the catalogue as POS with a label, and nothing else is POS except the two promotion permissions of D-110', () => {
    const pos = PERMISSION_CATALOG.filter((p) => p.module === 'POS');
    expect(pos.map((p) => p.action).sort()).toEqual(
      [
        ...Object.values(ConsumerPermission),
        'promotions.view',
        'promotions.manage',
      ].sort(),
    );
    for (const p of pos) {
      expect(p.label).toBeTruthy();
      expect(p.featureKey).toBeNull();
    }
  });

  it('[BE-PGRP-002] the Online Store, Messaging and Campaigns groups hold exactly the keys of the plan, and Security holds none', () => {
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
        'online_store.orders.view',
        'online_store.settings',
        'online_store.payments',
        'online_store.payments.view',
        'online_store.payments.refund',
        'online_store.messages.sms',
        'online_store.messages.email',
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
      [
        'campaigns.view',
        'campaigns.create',
        'campaigns.send',
        'campaigns.send_email',
      ].sort(),
    );
    // every user switches their own two-step login; admins use the `users` permission (owner decision, 29 Nov)
    expect(keys('SECURITY')).toEqual([]);
    expect(permissionDefinition('security.two_factor.manage')).toBeUndefined();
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

  it('[BE-PGRP-004] GroupPermission lists every dotted key of the catalogue (the two promotion keys are POS ones)', () => {
    expect(Object.values(GroupPermission).sort()).toEqual(
      PERMISSION_CATALOG.filter(
        (p) => p.module !== 'POS' || p.action.includes('.'),
      )
        .map((p) => p.action)
        .sort(),
    );
  });

  it('[BE-PGRP-005] the first migration inserts the catalogue (action, group, label, feature) plus the row the second one removes, so the two cannot drift', () => {
    const q = (value: string | null) =>
      value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`;
    const FIRST = PERMISSION_CATALOG.filter(
      (p) =>
        !ADDED_BY_D110.includes(p.action) &&
        !REWORDED_BY_D110.includes(p.action),
    );
    for (const p of FIRST) {
      expect(migration).toContain(
        `(${q(p.action)}, ${q(p.module)}, ${q(p.label)}, ${q(p.description)}, ${q(p.featureKey)})`,
      );
    }
    const rows = migration.match(/^ {2}\('[^']+', '/gm) ?? [];
    // What the catalogue held then: today's catalogue less the keys D-110 added (the reworded ones were in it, with older text)
    expect(rows).toHaveLength(
      PERMISSION_CATALOG.length -
        ADDED_BY_D110.length +
        REMOVED_BY_LATER_MIGRATION.length,
    );
    for (const action of REMOVED_BY_LATER_MIGRATION) {
      expect(migration).toContain(`('${action}', `);
    }
  });

  it('[BE-PGRP-009] the D-110 migration inserts exactly the added and reworded permissions, as the catalogue has them (action, group, label, text, feature), and nothing else', () => {
    const q = (value: string | null) =>
      value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`;
    const wanted = [...ADDED_BY_D110, ...REWORDED_BY_D110];
    for (const action of wanted) {
      const p = permissionDefinition(action)!;
      expect(p).toBeDefined();
      expect(migrationSplit).toContain(
        `(${q(p.action)}, ${q(p.module)}, ${q(p.label)}, ${q(p.description)}, ${q(p.featureKey)})`,
      );
    }
    const rows =
      migrationSplit.match(
        /^ {2}\('[^']+', '(POS|ONLINE_STORE|MESSAGING|CAMPAIGNS|SECURITY)', '/gm,
      ) ?? [];
    expect(rows).toHaveLength(wanted.length);
    // Every catalogue permission is in one migration or the other
    for (const p of PERMISSION_CATALOG) {
      const inFirst = migration.includes(`('${p.action}', `);
      const inSplit = migrationSplit.includes(`('${p.action}', `);
      expect(inFirst || inSplit).toBe(true);
    }
  });

  it('[BE-PGRP-010] the D-110 migration only adds: no drop, delete or truncate', () => {
    expect(migrationSplit.replace(/--.*$/gm, '')).not.toMatch(
      /\bDROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT|TYPE)\b|^\s*DELETE\b|\bTRUNCATE\b/im,
    );
  });

  it('[BE-PGRP-006] the migration only adds: no drop, delete or truncate, and no plan or role receives a permission', () => {
    // (ON DELETE CASCADE on the new tables' foreign keys is fine; a DELETE statement is not)
    expect(migration).not.toMatch(/\bDROP\b|^\s*DELETE\b|\bTRUNCATE\b/im);
    expect(migration).not.toMatch(/plan_permissions|role_permissions/);
  });

  it('[BE-PGRP-007] a permission that needs one feature OR another lists the extra ones: messaging works with SMS or email, nothing else is any-of', () => {
    for (const p of PERMISSION_CATALOG) {
      const messaging = p.module === 'MESSAGING';
      expect(p.altFeatureKeys).toEqual(messaging ? ['messaging.email'] : []);
      for (const key of p.altFeatureKeys) {
        expect(ALL_FEATURE_KEYS).toContain(key);
        expect(key).not.toBe(p.featureKey);
      }
    }
  });

  it("[BE-PGRP-008] the any-of migration sets exactly the catalogue's extra features, removes the two-step permission only when no role holds it, and drops nothing else", () => {
    const anyOf = PERMISSION_CATALOG.filter((p) => p.altFeatureKeys.length);
    const actions = anyOf.map((p) => `'${p.action}'`).join(', ');
    expect(migrationAnyOf).toContain(
      `SET "alt_feature_keys" = ARRAY['messaging.email']\nWHERE "action" IN (${actions})`,
    );
    expect(migrationAnyOf).toContain(
      `ADD COLUMN     "alt_feature_keys" TEXT[] DEFAULT ARRAY[]::TEXT[]`,
    );
    const stripped = migrationAnyOf.replace(/--.*$/gm, '');
    expect(stripped).not.toMatch(/\bDROP\b|\bTRUNCATE\b/i);
    // both deletes are guarded by "no role holds it" and touch only that one action
    const deletes = stripped.match(/DELETE FROM[\s\S]*?;/g) ?? [];
    expect(deletes).toHaveLength(2);
    for (const statement of deletes) {
      expect(statement).toContain("'security.two_factor.manage'");
      expect(statement).toMatch(
        /NOT EXISTS \(SELECT 1 FROM "role_permissions"/,
      );
    }
  });
});
