import { Prisma } from '@prisma/client';
import { GroupPermission as P } from '../common/features/permission-catalog';
import { findViolations } from '../common/features/permission-dependencies';
import { writeStoreAudit } from './store-provisioning';

/**
 * The roles a shop gets with the Online Store (docs/online-store/PLAN.md section 8.3). They are ordinary roles: the owner
 * can edit or delete them, and a deleted one is never made again. `sales` is on the two that work with web orders,
 * because the Online Orders screen and its actions need it. Since D-110 viewing and managing are separate keys: both roles can see
 * and manage web orders and see their payments; refunds (`online_store.payments.refund`), the payment settings and the
 * order-message switches stay with the shop's Admin unless the owner grants them.
 */
export const STORE_ROLE_TEMPLATES: ReadonlyArray<{
  name: string;
  actions: readonly string[];
}> = [
  {
    name: 'Store Manager',
    actions: [
      P.onlineStoreView,
      P.onlineStoreStorefrontEdit,
      P.onlineStoreProductsEdit,
      P.onlineStorePublish,
      P.onlineStoreSeo,
      P.onlineStoreMarketing,
      P.onlineStoreOffers,
      P.onlineStoreOrders,
      P.onlineStoreOrdersView,
      P.onlineStorePaymentsView,
      P.promotionsView,
      P.promotionsManage,
      'sales',
    ],
  },
  {
    name: 'Store Editor',
    actions: [
      P.onlineStoreView,
      P.onlineStoreStorefrontEdit,
      P.onlineStoreProductsEdit,
    ],
  },
  {
    name: 'Order Handler',
    actions: [
      P.onlineStoreView,
      P.onlineStoreOrders,
      P.onlineStoreOrdersView,
      P.onlineStorePaymentsView,
      'sales',
    ],
  },
];

/**
 * The template actions a role can hold when the plan only gives `available` of them: a permission whose requirement is not
 * available is left out too (D-130), so a default role is never made in breach of the dependency rules.
 */
export function coherentActions(wanted: readonly string[]): string[] {
  let kept = [...wanted];
  for (let i = 0; i < 10; i++) {
    const broken = new Set(
      findViolations(kept)
        .filter((v) => v.kind === 'permission')
        .map((v) => v.action),
    );
    if (!broken.size) break;
    kept = kept.filter((a) => !broken.has(a));
  }
  return kept;
}

const CREATED = 'roles.defaults_created';
const STRIPPED = 'roles.feature_off';
const RESTORED = 'roles.defaults_restored';
const HEALED = 'roles.defaults_healed';

type Tx = Prisma.TransactionClient;

/** The last thing that happened to the default roles, remembered in the store's audit log */
async function lastRoleEvent(tx: Tx, consumerId: number) {
  const row = await tx.storeAuditLog.findFirst({
    where: {
      consumer_id: consumerId,
      action: { in: [CREATED, STRIPPED, RESTORED] },
    },
    orderBy: { id: 'desc' },
    select: { action: true },
  });
  return row?.action ?? null;
}

/**
 * Creates the default roles the first time a shop has the Online Store, and gives their permissions back when the feature
 * returns after having been off (PLAN 8.4). Only permissions the shop is entitled to are given. The caller holds the
 * shop's store lock.
 */
export async function ensureDefaultStoreRoles(
  tx: Tx,
  consumerId: number,
  allowedPermissionIds: number[],
): Promise<void> {
  const last = await lastRoleEvent(tx, consumerId);
  if (last === CREATED || last === RESTORED) return;

  const allowed = new Set(allowedPermissionIds);
  const permissions = (
    await tx.permission.findMany({
      where: {
        action: { in: STORE_ROLE_TEMPLATES.flatMap((t) => [...t.actions]) },
      },
      select: { id: true, action: true },
    })
  ).filter((permission) => allowed.has(permission.id));
  // A plan with the feature but none of its permissions yet: try again once it has some
  if (!permissions.some((p) => p.action.startsWith('online_store.'))) return;

  const names: string[] = [];
  const granted: Record<string, string[]> = {};
  for (const template of STORE_ROLE_TEMPLATES) {
    const allowedActions = coherentActions(
      permissions
        .filter((p) => template.actions.includes(p.action))
        .map((p) => p.action),
    );
    const ids = permissions
      .filter((p) => allowedActions.includes(p.action))
      .map((p) => p.id);
    if (!ids.length) continue;
    const existing = await tx.role.findUnique({
      where: {
        consumer_id_name: { consumer_id: consumerId, name: template.name },
      },
      select: { id: true, is_admin: true },
    });
    // First time: a role the shop already made under this name is the shop's own and is left alone.
    // Feature back on: only roles that still exist get their permissions back.
    if (last === null ? existing : !existing || existing.is_admin) continue;
    const roleId =
      existing?.id ??
      (
        await tx.role.create({
          data: { consumer_id: consumerId, name: template.name },
        })
      ).id;
    await tx.rolePermission.createMany({
      data: ids.map((permission_id) => ({ role_id: roleId, permission_id })),
      skipDuplicates: true,
    });
    names.push(template.name);
    // What the role held right after this step: a role that still holds exactly this was never edited (see healDefaultStoreRoles)
    granted[template.name] = (
      await tx.rolePermission.findMany({
        where: { role_id: roleId },
        select: { permission: { select: { action: true } } },
      })
    )
      .map((row) => row.permission.action)
      .sort();
  }
  await writeStoreAudit(tx, {
    consumerId,
    action: last === null ? CREATED : RESTORED,
    entity: 'role',
    diff: { roles: names, granted },
  });
}

/**
 * Default roles heal (D-131): when the plan gains a permission a default template wants, a role that is still an unedited
 * template role gets it. "Unedited" is exact: the role holds precisely what the audit log says it was last given (created,
 * restored or healed by this code). A role the shop edited (any permission added or removed), renamed, or created itself
 * is never touched; shops whose roles were created before this record existed are left alone. Only permissions the shop
 * is entitled to are added, and the Admin role is never involved. Every heal is audited (`roles.defaults_healed`).
 * The caller holds the shop's store lock. Returns the roles that gained something.
 */
export async function healDefaultStoreRoles(
  tx: Tx,
  consumerId: number,
  allowedPermissionIds: number[],
): Promise<Array<{ role: string; added: string[] }>> {
  const last = await tx.storeAuditLog.findFirst({
    where: {
      consumer_id: consumerId,
      action: { in: [CREATED, STRIPPED, RESTORED, HEALED] },
    },
    orderBy: { id: 'desc' },
    select: { action: true, diff: true },
  });
  if (!last || last.action === STRIPPED) return [];
  const recorded = (last.diff as { granted?: Record<string, string[]> } | null)
    ?.granted;
  if (!recorded) return [];

  const allowed = new Set(allowedPermissionIds);
  const wanted = await tx.permission.findMany({
    where: {
      action: { in: STORE_ROLE_TEMPLATES.flatMap((t) => [...t.actions]) },
    },
    select: { id: true, action: true },
  });
  const nextGranted: Record<string, string[]> = { ...recorded };
  const healed: Array<{ role: string; added: string[] }> = [];
  for (const template of STORE_ROLE_TEMPLATES) {
    const was = recorded[template.name];
    if (!was) continue;
    const role = await tx.role.findUnique({
      where: {
        consumer_id_name: { consumer_id: consumerId, name: template.name },
      },
      select: {
        id: true,
        is_admin: true,
        permissions: { select: { permission: { select: { action: true } } } },
      },
    });
    if (!role || role.is_admin) continue;
    const held = role.permissions.map((p) => p.permission.action).sort();
    if (held.length !== was.length || held.some((a, i) => a !== was[i])) {
      continue; // the shop edited it
    }
    const grantable = new Set(
      coherentActions(
        wanted
          .filter(
            (p) => template.actions.includes(p.action) && allowed.has(p.id),
          )
          .map((p) => p.action),
      ),
    );
    const missing = wanted.filter(
      (p) => grantable.has(p.action) && !held.includes(p.action),
    );
    if (!missing.length) continue;
    await tx.rolePermission.createMany({
      data: missing.map((p) => ({ role_id: role.id, permission_id: p.id })),
      skipDuplicates: true,
    });
    nextGranted[template.name] = [
      ...held,
      ...missing.map((p) => p.action),
    ].sort();
    healed.push({ role: template.name, added: missing.map((p) => p.action) });
  }
  if (healed.length) {
    await writeStoreAudit(tx, {
      consumerId,
      action: HEALED,
      entity: 'role',
      diff: { roles: healed, granted: nextGranted },
    });
  }
  return healed;
}

/** The feature went away, and with it the permissions: note it, so they come back when the feature does */
export async function noteStoreRolesStripped(
  tx: Tx,
  consumerId: number,
): Promise<void> {
  const last = await lastRoleEvent(tx, consumerId);
  if (last !== CREATED && last !== RESTORED) return;
  await writeStoreAudit(tx, {
    consumerId,
    action: STRIPPED,
    entity: 'role',
  });
}
