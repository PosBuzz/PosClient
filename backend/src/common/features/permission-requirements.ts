import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { loadEffectiveFeatures } from './entitlements';
import { findViolations, Violation } from './permission-dependencies';

type Db = Prisma.TransactionClient | PrismaClient;

/** Refuses with 400 and a readable message naming the permissions and why, when a requirement is missing (D-130) */
export function assertRequirementsMet(
  held: Iterable<string>,
  features: Iterable<string> | undefined,
  subject: 'role' | 'plan',
): void {
  const violations = findViolations(held, features);
  if (!violations.length) return;
  const first = violations.slice(0, 3).map((v) => v.message);
  const more = violations.length - first.length;
  throw new BadRequestException(
    `This ${subject} cannot be saved: ${first.join(' ')}${
      more > 0 ? ` (${more} more)` : ''
    } Tick the required permissions too.`,
  );
}

export async function actionsOf(
  db: Db,
  permissionIds: number[],
): Promise<string[]> {
  if (!permissionIds.length) return [];
  const rows = await db.permission.findMany({
    where: { id: { in: permissionIds } },
    select: { action: true },
  });
  return rows.map((r) => r.action);
}

/** The unmet requirements of every non-Admin role of a shop (Admin roles are exempt), keyed `roleId|message` */
export async function shopRoleViolations(
  db: Db,
  consumerId: number,
): Promise<Map<string, Violation & { role_id: number; role_name: string }>> {
  const features = [...(await loadEffectiveFeatures(db, consumerId)).keys()];
  const roles = await db.role.findMany({
    where: { consumer_id: consumerId, is_admin: false },
    select: {
      id: true,
      name: true,
      permissions: { select: { permission: { select: { action: true } } } },
    },
  });
  const out = new Map<
    string,
    Violation & { role_id: number; role_name: string }
  >();
  for (const role of roles) {
    const held = role.permissions.map((p) => p.permission.action);
    for (const v of findViolations(held, features)) {
      out.set(`${role.id}|${v.message}`, {
        ...v,
        role_id: role.id,
        role_name: role.name,
      });
    }
  }
  return out;
}

/**
 * Run inside the transaction of a per-shop override change, after the change: a role of the shop that now lacks something
 * it needs (an email override switched off while a role may still send email campaigns) refuses the change. Violations
 * that already existed before the change are left alone (never silently changed, never blocking).
 */
export async function assertNoNewRoleViolations(
  before: Map<string, Violation>,
  db: Db,
  consumerId: number,
): Promise<void> {
  const after = await shopRoleViolations(db, consumerId);
  const fresh = [...after.entries()].filter(([key]) => !before.has(key));
  if (!fresh.length) return;
  const [, first] = fresh[0];
  throw new BadRequestException(
    `This change would leave the role "${first.role_name}" without something it needs. ${first.message} Take that permission from the role first.`,
  );
}
