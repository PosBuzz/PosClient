import { HOLDING_STATUSES } from '../consumer/sales/online-order-stock';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Store } from '@prisma/client';
import {
  loadAllowedPermissionIds,
  loadEffectiveFeatures,
} from '../common/features/entitlements';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { PrismaService } from '../prisma/prisma.service';
import { ensureDefaultStoreRoles } from './store-roles';
import { UpdateStoreSettingsDto } from './store.dto';
import {
  provisionStore,
  STORE_LOCK_NAMESPACE,
  writeStoreAudit,
} from './store-provisioning';
import { validateStorefrontData } from './storefront-schema';

/** Who asked, for the audit log */
export interface StoreActor {
  userId?: number | null;
  ip?: string | null;
}

/** Published and replaced versions kept per shop (PLAN section 5) */
export const STORE_VERSIONS_KEPT = 20;

/**
 * Online order states that hold, or can still re-take, stock in the online branch (PLAN 27.9); Out for delivery has taken
 * it out. A Pending order whose hold expired is included: confirming it holds the stock again in this branch.
 */
const OPEN_HOLD_STATUSES: string[] = [...HOLDING_STATUSES];

const num = (value: Prisma.Decimal | null) =>
  value === null ? null : Number(value);

/**
 * The shop's own side of the Online Store (docs/online-store/PLAN.md sections 5, 8.4, 27.9): creating the store, reading and
 * changing its settings, publishing and unpublishing the site, and choosing the online branch. Routes sit behind the
 * `online_store` feature and the online-store permissions; nothing here checks them again.
 */
@Injectable()
export class StoreService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates what the shop's Online Store needs and returns the store. Safe to call again and from several requests at
   * once: it only adds what is missing (see `provisionStore`).
   */
  async ensureStore(consumerId: number): Promise<Store> {
    const store = await this.prisma.$transaction(async (tx) => {
      const found = await provisionStore(tx, consumerId);
      // Shops that had the Online Store before the default roles existed get them on their first visit
      const features = await loadEffectiveFeatures(tx, consumerId);
      if (found && features.has(FEATURE_KEYS.onlineStore)) {
        await ensureDefaultStoreRoles(
          tx,
          consumerId,
          await loadAllowedPermissionIds(tx, consumerId, features),
        );
      }
      return found;
    });
    if (!store) throw new NotFoundException('Shop not found.');
    return store;
  }

  /** Everything the Online Store settings screen shows */
  async getSettings(consumerId: number) {
    const store = await this.ensureStore(consumerId);
    return this.view(this.prisma, store);
  }

  async updateSettings(
    consumerId: number,
    dto: UpdateStoreSettingsDto,
    actor: StoreActor = {},
  ) {
    const store = await this.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      const diff: Record<string, [unknown, unknown]> = {};
      const delivery = await tx.storeDeliverySetting.findUniqueOrThrow({
        where: { consumer_id: consumerId },
      });
      const deliveryData: Prisma.StoreDeliverySettingUpdateInput = {};
      const deliveryFields = [
        'inside_dhaka',
        'outside_dhaka',
        'free_over',
        'free_over_scope',
        'few_left_threshold',
        'hold_expiry_hours',
      ] as const;
      for (const field of deliveryFields) {
        const next = dto[field];
        if (next === undefined) continue;
        const before =
          field === 'free_over_scope' ||
          field === 'few_left_threshold' ||
          field === 'hold_expiry_hours'
            ? delivery[field]
            : num(delivery[field]);
        if (before !== next) diff[field] = [before, next];
        (deliveryData as Record<string, unknown>)[field] = next;
      }
      if (Object.keys(deliveryData).length) {
        await tx.storeDeliverySetting.update({
          where: { consumer_id: consumerId },
          data: deliveryData,
        });
      }

      if (dto.cod_enabled !== undefined || dto.cod_instructions !== undefined) {
        const cod = await tx.storePaymentMethod.findUniqueOrThrow({
          where: {
            consumer_id_method: { consumer_id: consumerId, method: 'COD' },
          },
        });
        if (dto.cod_enabled !== undefined && dto.cod_enabled !== cod.enabled) {
          diff.cod_enabled = [cod.enabled, dto.cod_enabled];
        }
        if (
          dto.cod_instructions !== undefined &&
          dto.cod_instructions !== cod.instructions
        ) {
          diff.cod_instructions = [cod.instructions, dto.cod_instructions];
        }
        await tx.storePaymentMethod.update({
          where: { id: cod.id },
          data: {
            enabled: dto.cod_enabled,
            instructions: dto.cod_instructions,
          },
        });
      }

      if (dto.online_branch_name !== undefined) {
        const name = dto.online_branch_name.trim();
        if (!name) {
          throw new BadRequestException('The branch name cannot be empty.');
        }
        const branch = await tx.branch.findFirstOrThrow({
          where: { consumer_id: consumerId, is_online: true },
        });
        if (branch.name !== name) {
          const clash = await tx.branch.findFirst({
            where: { consumer_id: consumerId, name, id: { not: branch.id } },
            select: { id: true },
          });
          if (clash) {
            throw new ConflictException(
              'Another branch already has this name.',
            );
          }
          await tx.branch.update({ where: { id: branch.id }, data: { name } });
          diff.online_branch_name = [branch.name, name];
        }
      }

      if (Object.keys(diff).length) {
        await writeStoreAudit(tx, {
          consumerId,
          userId: actor.userId,
          ip: actor.ip,
          action: 'settings.updated',
          entity: 'store',
          entityId: store.id,
          diff: diff as Prisma.InputJsonValue,
        });
      }
    });
    return this.getSettings(consumerId);
  }

  /**
   * Puts the current draft of the site live. The draft stays as the working copy; the live site is an immutable copy of it.
   * The copy it replaces is archived and only the last 20 are kept.
   */
  async publish(consumerId: number, actor: StoreActor = {}) {
    await this.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STORE_LOCK_NAMESPACE}::int, ${consumerId}::int)`;
      const store = await tx.store.findUniqueOrThrow({
        where: { consumer_id: consumerId },
      });
      if (store.status === 'SUSPENDED') {
        throw new ConflictException(
          'The online store is suspended, so it cannot be published.',
        );
      }
      const draft = await tx.storefrontVersion.findFirstOrThrow({
        where: { consumer_id: consumerId, status: 'DRAFT' },
      });
      const checked = validateStorefrontData(draft.data);
      if (!checked.ok) throw new BadRequestException(checked.message);

      await tx.storefrontVersion.updateMany({
        where: { consumer_id: consumerId, status: 'PUBLISHED' },
        data: { status: 'ARCHIVED' },
      });
      const now = new Date();
      const published = await tx.storefrontVersion.create({
        data: {
          consumer_id: consumerId,
          status: 'PUBLISHED',
          data: checked.data as unknown as Prisma.InputJsonValue,
          created_by: actor.userId ?? null,
          published_at: now,
        },
      });
      await tx.store.update({
        where: { id: store.id },
        data: { status: 'LIVE', published_version_id: published.id },
      });
      const stale = await tx.storefrontVersion.findMany({
        where: {
          consumer_id: consumerId,
          status: { in: ['PUBLISHED', 'ARCHIVED'] },
        },
        orderBy: [{ published_at: 'desc' }, { id: 'desc' }],
        skip: STORE_VERSIONS_KEPT,
        select: { id: true },
      });
      if (stale.length) {
        await tx.storefrontVersion.deleteMany({
          where: { id: { in: stale.map((row) => row.id) } },
        });
      }
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'store.published',
        entity: 'store',
        entityId: store.id,
        diff: { version_id: published.id },
      });
    });
    return this.getSettings(consumerId);
  }

  /** Takes the site offline (the store goes back to DRAFT and the live copy is archived) */
  async unpublish(consumerId: number, actor: StoreActor = {}) {
    await this.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STORE_LOCK_NAMESPACE}::int, ${consumerId}::int)`;
      const store = await tx.store.findUniqueOrThrow({
        where: { consumer_id: consumerId },
      });
      if (store.status !== 'LIVE') {
        throw new ConflictException('The online store is not live.');
      }
      await tx.storefrontVersion.updateMany({
        where: { consumer_id: consumerId, status: 'PUBLISHED' },
        data: { status: 'ARCHIVED' },
      });
      await tx.store.update({
        where: { id: store.id },
        data: { status: 'DRAFT', published_version_id: null },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'store.unpublished',
        entity: 'store',
        entityId: store.id,
        diff: { version_id: store.published_version_id },
      });
    });
    return this.getSettings(consumerId);
  }

  /**
   * Points the online store at another of the shop's branches (for example its warehouse). The previous online branch becomes
   * an ordinary branch, or is removed when it was never used. Refused while web orders still hold stock in the current one.
   */
  async chooseOnlineBranch(
    consumerId: number,
    branchId: number,
    actor: StoreActor = {},
  ) {
    await this.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STORE_LOCK_NAMESPACE}::int, ${consumerId}::int)`;
      const target = await tx.branch.findFirst({
        where: { id: branchId, consumer_id: consumerId },
      });
      if (!target) throw new NotFoundException('Branch not found.');
      if (target.is_online) return;
      if (target.is_main) {
        throw new BadRequestException(
          'The main branch cannot be the online store branch. Transfer stock to the online branch instead.',
        );
      }
      const current = await tx.branch.findFirstOrThrow({
        where: { consumer_id: consumerId, is_online: true },
        include: {
          _count: {
            select: {
              inventory: true,
              transfers_from: true,
              transfers_to: true,
              InventoryAdjustment: true,
              Sales: true,
              Returns: true,
              inventory_audit_logs: true,
              operational_costs: true,
            },
          },
        },
      });
      const holds = await tx.sale.count({
        where: {
          consumer_id: consumerId,
          branch_id: current.id,
          is_online_order: true,
          stock_mode: 'HOLD_THEN_DEDUCT',
          deleted_at: null,
          online_order_status: { in: OPEN_HOLD_STATUSES },
        },
      });
      if (holds > 0) {
        throw new ConflictException(
          'Finish or cancel the open web orders before changing the online branch.',
        );
      }
      await tx.branch.update({
        where: { id: current.id },
        data: { is_online: false },
      });
      await tx.branch.update({
        where: { id: target.id },
        data: { is_online: true },
      });
      const used = Object.values(current._count).some((count) => count > 0);
      if (!used) await tx.branch.delete({ where: { id: current.id } });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'online_branch.changed',
        entity: 'branch',
        entityId: target.id,
        diff: {
          from: current.id,
          to: target.id,
          previous_removed: !used,
        },
      });
    });
    return this.getSettings(consumerId);
  }

  private async view(
    db: PrismaService | Prisma.TransactionClient,
    store: Store,
  ) {
    const consumerId = store.consumer_id;
    const [branch, domains, delivery, methods, draft, published, branches] =
      await Promise.all([
        db.branch.findFirst({
          where: { consumer_id: consumerId, is_online: true },
          select: { id: true, name: true },
        }),
        db.storeDomain.findMany({
          where: { consumer_id: consumerId },
          orderBy: [{ is_primary: 'desc' }, { id: 'asc' }],
          select: {
            id: true,
            hostname: true,
            kind: true,
            is_primary: true,
            status: true,
          },
        }),
        db.storeDeliverySetting.findUnique({
          where: { consumer_id: consumerId },
        }),
        db.storePaymentMethod.findMany({
          where: { consumer_id: consumerId },
          orderBy: { position: 'asc' },
          select: { method: true, enabled: true, instructions: true },
        }),
        db.storefrontVersion.findFirst({
          where: { consumer_id: consumerId, status: 'DRAFT' },
          select: { id: true },
        }),
        store.published_version_id
          ? db.storefrontVersion.findUnique({
              where: { id: store.published_version_id },
              select: { id: true, published_at: true },
            })
          : null,
        db.branch.findMany({
          where: { consumer_id: consumerId },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, is_main: true, is_online: true },
        }),
      ]);
    return {
      store: {
        id: store.id,
        status: store.status,
        suspended_reason: store.suspended_reason,
        currency: store.currency,
        draft_version_id: draft?.id ?? null,
        published_version_id: published?.id ?? null,
        published_at: published?.published_at ?? null,
      },
      online_branch: branch,
      branches,
      domains,
      delivery: delivery && {
        inside_dhaka: num(delivery.inside_dhaka),
        outside_dhaka: num(delivery.outside_dhaka),
        free_over: num(delivery.free_over),
        free_over_scope: delivery.free_over_scope,
        few_left_threshold: delivery.few_left_threshold,
        hold_expiry_hours: delivery.hold_expiry_hours,
      },
      payment_methods: methods,
    };
  }
}
