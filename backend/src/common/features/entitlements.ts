import { Prisma, PrismaClient } from '@prisma/client';
import {
  provisionStore,
  suspendStoreForPlan,
} from '../../store/store-provisioning';
import {
  ensureDefaultStoreRoles,
  healDefaultStoreRoles,
  noteStoreRolesStripped,
} from '../../store/store-roles';
import { FEATURE_KEYS } from './feature-keys';

/**
 * What a shop is entitled to: its plan's features, changed by per-shop overrides, and the permissions that follow.
 * These are plain functions over a Prisma client so they can run inside the transaction that changes a plan, an
 * override or a shop's plan (a downgrade strips role permissions in the same transaction as the change).
 */
type Db = Prisma.TransactionClient | PrismaClient;

export interface EffectiveFeature {
  key: string;
  /** null = unlimited (or "all") for a feature with a limit, and always null for an on/off feature */
  limit: number | null;
  source: 'plan' | 'override';
}

/** The features of which a permission needs ANY one (empty = it needs none). `alt_feature_keys` add to `feature_key`. */
export function permissionFeatureKeys(permission: {
  feature_key: string | null;
  alt_feature_keys?: string[] | null;
}): string[] {
  if (!permission.feature_key) return [];
  return [permission.feature_key, ...(permission.alt_feature_keys ?? [])];
}

export const isExpired = (expiresAt: Date | null, now: Date) =>
  expiresAt !== null && expiresAt.getTime() <= now.getTime();

/**
 * Effective features of a shop: the unexpired override for a key if there is one (it replaces the plan row,
 * including its limit; `enabled = false` switches the feature off), otherwise the plan's feature.
 */
export async function loadEffectiveFeatures(
  db: Db,
  consumerId: number,
  now: Date = new Date(),
): Promise<Map<string, EffectiveFeature>> {
  const consumer = await db.consumer.findUnique({
    where: { id: consumerId },
    select: { plan_id: true },
  });
  const effective = new Map<string, EffectiveFeature>();
  if (!consumer) return effective;

  const planFeatures = await db.planFeature.findMany({
    where: { plan_id: consumer.plan_id },
    select: { feature_key: true, limit_value: true },
    orderBy: { id: 'asc' },
  });
  for (const row of planFeatures) {
    effective.set(row.feature_key, {
      key: row.feature_key,
      limit: row.limit_value,
      source: 'plan',
    });
  }

  const overrides = await db.consumerFeatureOverride.findMany({
    where: { consumer_id: consumerId },
    select: {
      feature_key: true,
      enabled: true,
      limit_value: true,
      expires_at: true,
    },
    orderBy: { id: 'asc' },
  });
  for (const row of overrides) {
    if (isExpired(row.expires_at, now)) continue;
    if (row.enabled) {
      effective.set(row.feature_key, {
        key: row.feature_key,
        limit: row.limit_value,
        source: 'override',
      });
    } else {
      effective.delete(row.feature_key);
    }
  }
  return effective;
}

/**
 * Permission ids a shop's roles may hold: those its plan includes, plus those an unexpired override grants through
 * a feature the plan lacks (a paid add-on), always limited to permissions whose required feature (any one of them, for an any-of permission) the shop has.
 */
export async function loadAllowedPermissionIds(
  db: Db,
  consumerId: number,
  features: Map<string, EffectiveFeature>,
  now: Date = new Date(),
): Promise<number[]> {
  const consumer = await db.consumer.findUnique({
    where: { id: consumerId },
    select: { plan_id: true },
  });
  if (!consumer) return [];

  const fromPlan = await db.planPermission.findMany({
    where: { plan_id: consumer.plan_id },
    select: {
      permission: {
        select: { id: true, feature_key: true, alt_feature_keys: true },
      },
    },
  });
  const addOnKeys = (
    await db.consumerFeatureOverride.findMany({
      where: { consumer_id: consumerId, enabled: true },
      select: { feature_key: true, expires_at: true },
    })
  )
    .filter((row) => !isExpired(row.expires_at, now))
    .map((row) => row.feature_key);
  const fromAddOns = addOnKeys.length
    ? await db.permission.findMany({
        where: {
          OR: [
            { feature_key: { in: addOnKeys } },
            { alt_feature_keys: { hasSome: addOnKeys } },
          ],
        },
        select: { id: true, feature_key: true, alt_feature_keys: true },
      })
    : [];

  const allowed = new Set<number>();
  for (const permission of [
    ...fromPlan.map((row) => row.permission),
    ...fromAddOns,
  ]) {
    const needs = permissionFeatureKeys(permission);
    if (needs.length === 0 || needs.some((key) => features.has(key))) {
      allowed.add(permission.id);
    }
  }
  return [...allowed];
}

/**
 * Makes a shop's roles match what it is entitled to, in the caller's transaction: every permission the shop is no
 * longer entitled to is removed from ALL of its roles; with `grantAdmin` the Admin role(s) also receive every
 * permission the shop is entitled to (a plan change, or a feature turning on).
 */
export async function enforceEntitlements(
  tx: Prisma.TransactionClient,
  consumerId: number,
  options: { grantAdmin: boolean; now?: Date },
): Promise<{ allowedPermissionIds: number[]; adminRoleIds: number[] }> {
  const now = options.now ?? new Date();
  const features = await loadEffectiveFeatures(tx, consumerId, now);
  const allowedPermissionIds = await loadAllowedPermissionIds(
    tx,
    consumerId,
    features,
    now,
  );

  await tx.rolePermission.deleteMany({
    where: {
      role: { consumer_id: consumerId },
      permission_id: { notIn: allowedPermissionIds },
    },
  });

  const adminRoleIds: number[] = [];
  if (options.grantAdmin) {
    const adminRoles = await tx.role.findMany({
      where: { consumer_id: consumerId, is_admin: true },
      select: { id: true },
    });
    for (const role of adminRoles) {
      adminRoleIds.push(role.id);
      if (allowedPermissionIds.length) {
        await tx.rolePermission.createMany({
          data: allowedPermissionIds.map((permission_id) => ({
            role_id: role.id,
            permission_id,
          })),
          skipDuplicates: true,
        });
      }
    }
  }

  // The Online Store follows its feature (PLAN 8.4, 27.9), in the same transaction: turning it on creates the store, its
  // free address and the Online branch (or brings a store suspended by an earlier downgrade back); turning it off
  // suspends a live store and deletes nothing.
  // The default store roles (PLAN 8.3) come with the feature, and their permissions come back with it (8.4).
  if (features.has(FEATURE_KEYS.onlineStore)) {
    if (await provisionStore(tx, consumerId)) {
      await ensureDefaultStoreRoles(tx, consumerId, allowedPermissionIds);
      await healDefaultStoreRoles(tx, consumerId, allowedPermissionIds);
    }
  } else {
    await suspendStoreForPlan(tx, consumerId);
    await noteStoreRolesStripped(tx, consumerId);
  }
  return { allowedPermissionIds, adminRoleIds };
}

/**
 * A plan or override gave the shop a permission: unedited default store roles receive the ones their template wants (D-131).
 * No-op for a shop without the Online Store.
 */
export async function healShopDefaultRoles(
  tx: Prisma.TransactionClient,
  consumerId: number,
  now: Date = new Date(),
): Promise<void> {
  const features = await loadEffectiveFeatures(tx, consumerId, now);
  if (!features.has(FEATURE_KEYS.onlineStore)) return;
  const allowed = await loadAllowedPermissionIds(tx, consumerId, features, now);
  await healDefaultStoreRoles(tx, consumerId, allowed);
}
