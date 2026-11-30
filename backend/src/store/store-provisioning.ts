import { Logger } from '@nestjs/common';
import { Prisma, Store } from '@prisma/client';
import { defaultStorefrontData } from './storefront-schema';
import { normalizeHost, subdomainHostname } from './store-host';

/**
 * Creating and pausing a shop's store (docs/online-store/PLAN.md sections 8.4 and 27.9). These are plain functions over a
 * transaction client so the same code runs inside the transaction that turns the plan feature on or off
 * (`enforceEntitlements`) and inside `StoreService.ensureStore`. Every function is idempotent.
 */
const logger = new Logger('StoreProvisioning');

/** Where the free store addresses live: `STORE_BASE_DOMAIN`, `localhost` when unset or not a hostname */
export function storeBaseDomain(): string {
  return (
    normalizeHost(process.env.STORE_BASE_DOMAIN ?? 'localhost') ?? 'localhost'
  );
}

/** Names tried for the shop's online branch, in order; the unique (shop, name) rule decides which is free */
const ONLINE_BRANCH_NAMES = ['Online', 'Online Store', 'Web Store'];

/** Namespace of the advisory lock that serialises provisioning of one shop */
export const STORE_LOCK_NAMESPACE = 5001;

async function lockShop(tx: Prisma.TransactionClient, consumerId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STORE_LOCK_NAMESPACE}::int, ${consumerId}::int)`;
}

async function freeOnlineBranchName(
  tx: Prisma.TransactionClient,
  consumerId: number,
): Promise<string> {
  const taken = new Set(
    (
      await tx.branch.findMany({
        where: { consumer_id: consumerId },
        select: { name: true },
      })
    ).map((branch) => branch.name),
  );
  const free = ONLINE_BRANCH_NAMES.find((name) => !taken.has(name));
  if (free) return free;
  let n = 2;
  while (taken.has(`Online ${n}`)) n += 1;
  return `Online ${n}`;
}

/** Makes the shop's Admin users able to see the online branch, as for any new branch */
async function assignBranchToAdmins(
  tx: Prisma.TransactionClient,
  consumerId: number,
  branchId: number,
) {
  const admins = await tx.user.findMany({
    where: { consumer_id: consumerId, role: { is_admin: true } },
    select: { id: true },
  });
  if (admins.length) {
    await tx.userBranch.createMany({
      data: admins.map((user) => ({ user_id: user.id, branch_id: branchId })),
      skipDuplicates: true,
    });
  }
}

export async function writeStoreAudit(
  tx: Prisma.TransactionClient,
  entry: {
    consumerId: number;
    userId?: number | null;
    action: string;
    entity: string;
    entityId?: string | number | null;
    diff?: Prisma.InputJsonValue;
    ip?: string | null;
  },
) {
  await tx.storeAuditLog.create({
    data: {
      consumer_id: entry.consumerId,
      user_id: entry.userId ?? null,
      action: entry.action,
      entity: entry.entity,
      entity_id: entry.entityId == null ? null : String(entry.entityId),
      diff: entry.diff,
      ip: entry.ip ?? null,
    },
  });
}

/**
 * Makes sure the shop has everything the Online Store needs, creating only what is missing: the store (DRAFT), its free
 * subdomain address (the primary host until a custom domain is Live), the Online branch (not counted against the plan's
 * branch limit), a first draft of the site, the delivery settings and Cash on delivery. A store that the plan change
 * suspended comes back (LIVE if it had a published version, else DRAFT). Returns null for a shop that does not exist or is
 * deleted.
 */
export async function provisionStore(
  tx: Prisma.TransactionClient,
  consumerId: number,
): Promise<Store | null> {
  await lockShop(tx, consumerId);
  const consumer = await tx.consumer.findUnique({
    where: { id: consumerId },
    select: {
      id: true,
      subdomain: true,
      company_name: true,
      email: true,
      phone: true,
      deleted_at: true,
    },
  });
  if (!consumer || consumer.deleted_at) return null;

  let store = await tx.store.findUnique({ where: { consumer_id: consumerId } });
  let created = false;
  if (!store) {
    store = await tx.store.create({ data: { consumer_id: consumerId } });
    created = true;
  }

  // The free address. A hostname another shop already holds is left alone (the shop gets no free address until support
  // sorts it out) rather than failing the plan change that turned the feature on.
  const hasSubdomain = await tx.storeDomain.findFirst({
    where: { consumer_id: consumerId, kind: 'SUBDOMAIN' },
    select: { id: true },
  });
  if (!hasSubdomain) {
    const hostname = subdomainHostname(consumer.subdomain, storeBaseDomain());
    const owner = hostname
      ? await tx.storeDomain.findUnique({
          where: { hostname },
          select: { consumer_id: true },
        })
      : null;
    if (hostname && !owner) {
      const hasPrimary = await tx.storeDomain.findFirst({
        where: { consumer_id: consumerId, is_primary: true },
        select: { id: true },
      });
      await tx.storeDomain.create({
        data: {
          consumer_id: consumerId,
          hostname,
          kind: 'SUBDOMAIN',
          is_primary: !hasPrimary,
          status: 'LIVE',
        },
      });
    } else {
      logger.warn(
        `Shop ${consumerId} got no free store address: ${hostname ?? consumer.subdomain} is not available`,
      );
    }
  }

  // The online branch: one per shop, never the main branch
  const online = await tx.branch.findFirst({
    where: { consumer_id: consumerId, is_online: true },
    select: { id: true },
  });
  if (!online) {
    const branch = await tx.branch.create({
      data: {
        consumer_id: consumerId,
        name: await freeOnlineBranchName(tx, consumerId),
        address: 'Online store',
        email: consumer.email,
        phone: consumer.phone,
        is_main: false,
        is_warehouse: false,
        is_online: true,
      },
    });
    await assignBranchToAdmins(tx, consumerId, branch.id);
    await writeStoreAudit(tx, {
      consumerId,
      action: 'online_branch.created',
      entity: 'branch',
      entityId: branch.id,
    });
  }

  const draft = await tx.storefrontVersion.findFirst({
    where: { consumer_id: consumerId, status: 'DRAFT' },
    select: { id: true },
  });
  if (!draft) {
    await tx.storefrontVersion.create({
      data: {
        consumer_id: consumerId,
        status: 'DRAFT',
        data: defaultStorefrontData(
          consumer.company_name,
        ) as unknown as Prisma.InputJsonValue,
      },
    });
  }

  await tx.storeDeliverySetting.upsert({
    where: { consumer_id: consumerId },
    create: { consumer_id: consumerId },
    update: {},
  });
  await tx.storePaymentMethod.upsert({
    where: { consumer_id_method: { consumer_id: consumerId, method: 'COD' } },
    create: { consumer_id: consumerId, method: 'COD', enabled: true },
    update: {},
  });

  if (store.status === 'SUSPENDED' && store.suspended_reason === 'PLAN') {
    store = await tx.store.update({
      where: { id: store.id },
      data: {
        status: store.published_version_id ? 'LIVE' : 'DRAFT',
        suspended_reason: null,
      },
    });
    await writeStoreAudit(tx, {
      consumerId,
      action: 'store.resumed',
      entity: 'store',
      entityId: store.id,
      diff: { status: store.status, reason: 'plan_restored' },
    });
  }
  if (created) {
    await writeStoreAudit(tx, {
      consumerId,
      action: 'store.created',
      entity: 'store',
      entityId: store.id,
    });
  }
  return store;
}

/**
 * The shop no longer has the Online Store feature (PLAN 8.4): a LIVE store becomes SUSPENDED (the site shows its closed
 * page and checkout is refused). A store that was never published stays DRAFT; nothing is deleted. Returns whether a
 * store was suspended.
 */
export async function suspendStoreForPlan(
  tx: Prisma.TransactionClient,
  consumerId: number,
): Promise<boolean> {
  const store = await tx.store.findUnique({
    where: { consumer_id: consumerId },
    select: { id: true, status: true },
  });
  if (!store || store.status !== 'LIVE') return false;
  await tx.store.update({
    where: { id: store.id },
    data: { status: 'SUSPENDED', suspended_reason: 'PLAN' },
  });
  await writeStoreAudit(tx, {
    consumerId,
    action: 'store.suspended',
    entity: 'store',
    entityId: store.id,
    diff: { reason: 'plan_lost' },
  });
  return true;
}
