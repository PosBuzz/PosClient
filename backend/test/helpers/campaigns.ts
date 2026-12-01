import { PrismaClient } from '@prisma/client';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import {
  createCustomer,
  seedPermissionCatalog,
  seedSmsPrices,
} from '../factories';
import { newWorld, World } from './domain';

type Boot = Parameters<typeof newWorld>[1];

/** Every group permission of messaging and campaigns */
export const GROUP_PERMISSIONS = [
  'messaging.view',
  'messaging.send',
  'messaging.templates',
  'messaging.settings',
  'messaging.billing',
  'campaigns.view',
  'campaigns.create',
  'campaigns.send',
  'campaigns.send_email',
] as const;

/**
 * A shop that has the plan features `campaigns` and `messaging.sms`, SMS prices, and a user holding every messaging and
 * campaigns permission (plus `sales`). `topUp` loads credit; `customer` makes a customer with a mobile number.
 */
export async function campaignWorld(db: PrismaClient, boot: Boot) {
  const w = await newWorld(db, boot);
  await seedPermissionCatalog(db);
  await seedSmsPrices(db);
  for (const feature of ['campaigns', 'messaging.sms']) {
    await db.planFeature.create({
      data: { plan_id: w.tenant.plan.id, feature_key: feature },
    });
  }
  const permissions = await db.permission.findMany({
    where: { action: { in: [...GROUP_PERMISSIONS, 'sales'] } },
  });
  await db.planPermission.createMany({
    data: permissions.map((p) => ({
      plan_id: w.tenant.plan.id,
      permission_id: p.id,
    })),
    skipDuplicates: true,
  });
  await boot.app.get(FEATURE_CACHE, { strict: false }).clear();
  const manager = await w.tenant.user([...GROUP_PERMISSIONS, 'sales'] as never);
  const shop = w.tenant.consumer.id;
  let n = 0;
  return {
    w,
    shop,
    manager,
    identity: {
      id: manager.id,
      email: manager.email,
      consumer_id: shop,
    },
    topUp: (amountPoisha: number, consumerId = shop) =>
      boot.get(SmsCreditService).credit({
        consumerId,
        amountPoisha,
        kind: 'TOPUP',
        reference: 'test',
        actorAdminId: null,
      }),
    customer: (over: Record<string, unknown> = {}) => {
      n += 1;
      return createCustomer(db, {
        consumer_id: shop,
        name: `Cust ${n}`,
        phone: `01711${String(100000 + n)}`,
        ...over,
      });
    },
  };
}
export type CampaignWorld = Awaited<ReturnType<typeof campaignWorld>>;
export type { World };
