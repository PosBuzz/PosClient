/**
 * Read-only audit (D-130): counts and lists the existing plans and roles that hold a permission without what it needs.
 * It changes nothing. Run against any database:  DATABASE_URL=... npx tsx prisma/audit-permission-dependencies.ts
 */
import { PrismaClient } from '@prisma/client';
import { findViolations } from '../src/common/features/permission-dependencies';
import { loadEffectiveFeatures } from '../src/common/features/entitlements';

async function main() {
  const prisma = new PrismaClient();
  try {
    const plans = await prisma.plan.findMany({
      include: {
        permissions: { include: { permission: true } },
        features: true,
      },
    });
    let planCount = 0;
    for (const plan of plans) {
      const v = findViolations(
        plan.permissions.map((p) => p.permission.action),
        plan.features.map((f) => f.feature_key),
      );
      if (v.length) {
        planCount++;
        console.log(`PLAN ${plan.id} "${plan.name}"`);
        v.forEach((x) => console.log(`  - ${x.message}`));
      }
    }
    const consumers = await prisma.consumer.findMany({
      where: { deleted_at: null },
      select: { id: true },
    });
    let roleCount = 0;
    for (const consumer of consumers) {
      const features = [
        ...(await loadEffectiveFeatures(prisma, consumer.id)).keys(),
      ];
      const roles = await prisma.role.findMany({
        where: { consumer_id: consumer.id, is_admin: false },
        include: { permissions: { include: { permission: true } } },
      });
      for (const role of roles) {
        const v = findViolations(
          role.permissions.map((p) => p.permission.action),
          features,
        );
        if (v.length) {
          roleCount++;
          console.log(`ROLE ${role.id} "${role.name}" (shop ${consumer.id})`);
          v.forEach((x) => console.log(`  - ${x.message}`));
        }
      }
    }
    console.log(
      `\n${planCount} plan(s) of ${plans.length} and ${roleCount} role(s) violate the table. Nothing was changed.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}
void main();
