import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OutboxService } from '../../outbox/outbox.service';
import { PrismaService } from '../../prisma/prisma.service';
import { applyOnlineOrderUpdate } from '../delivery-partners/ledger/order-update';
import { reserveAvailableStock } from '../inventory/utils/stock-mutation.util';
import type { OnlineOrderStatus } from './dto/update-online-order-status.dto';
import {
  desiredStockState,
  moveOnlineOrderStockById,
} from './online-order-stock';
import {
  allocateFifo,
  sellableBatchesFifo,
} from './utils/batch-allocation.util';
import {
  asQty,
  isQuantity,
  variantsRefusingDecimals,
} from '../../common/utils/quantity';

type Tx = Prisma.TransactionClient;

/** The default for `store_delivery_settings.hold_expiry_hours` (PLAN 27.9: PENDING for more than 48 hours) */
export const DEFAULT_HOLD_EXPIRY_HOURS = 48;

/** One line of a web order is short of stock in the Online branch; `variant_id` says which one */
export class OnlineStockShortError extends BadRequestException {
  constructor(
    readonly variant_id: number,
    available: number,
    requested: number,
  ) {
    super(
      `Not enough stock for product variant ${variant_id}. Available: ${available}, Requested: ${requested}.`,
    );
  }
}

export interface PlaceOnlineOrderItem {
  variant_id: number;
  quantity: number;
  unit_price: Prisma.Decimal | number | string;
  sold_unit_price?: Prisma.Decimal | number | string | null;
  average_discount_amount?: Prisma.Decimal | number | string;
  special_discount_amount?: Prisma.Decimal | number | string;
  promotion_discount_amount?: Prisma.Decimal | number | string;
  applied_promotion_id?: number | null;
  tax_amount?: Prisma.Decimal | number | string;
  line_total: Prisma.Decimal | number | string;
}

/** Fields the helper decides itself; the caller cannot set them */
type ReservedSaleFields =
  | 'consumer_id'
  | 'branch_id'
  | 'user_id'
  | 'sale_type'
  | 'is_online_order'
  | 'online_order_status'
  | 'stock_mode'
  | 'stock_state'
  | 'hold_expired_at'
  | 'is_delivery_later'
  | 'delivery_status';

export interface PlaceOnlineOrderInput {
  consumerId: number;
  /** The staff user, or null for a web order placed by a customer */
  userId?: number | null;
  /** The sale row (numbers, customer, totals, payment status ...); `sale_number` is the caller's (`W-` prefix for web orders) */
  sale: Omit<Prisma.SaleUncheckedCreateInput, ReservedSaleFields>;
  items: PlaceOnlineOrderItem[];
  /** Web-order details (UTM, consent, payment method, idempotency key); written in the same transaction */
  meta?: Omit<
    Prisma.OnlineOrderMetaUncheckedCreateInput,
    'consumer_id' | 'sale_id'
  >;
}

/**
 * The stock side of online orders for the rest of the system (docs/online-store/PLAN.md 27.9, Step 5b, D-089):
 * - `placeOnlineOrder` is what the public order endpoint calls inside its own transaction: it creates the sale in the
 *   Online branch (PENDING, HOLD_THEN_DEDUCT), its lines, the batch allocations and the hold, or throws and leaves nothing;
 * - `changeStatus` moves an order along its statuses with the stock (what staff do on Online Orders), for the payment
 *   steps that must cancel an order whose payment failed;
 * - `releaseExpiredHolds` is the maintenance job that gives back the hold of orders left PENDING too long.
 * Everything takes the caller's transaction where it writes, so the order and its stock commit or roll back together.
 * A placed order is PENDING and counts nowhere; confirming it (staff, or `changeStatus`) is what adds it to sales,
 * awards points and announces `sale.created` (online-order-revenue.ts, D-091).
 */
@Injectable()
export class OnlineOrderStockService {
  private readonly logger = new Logger(OnlineOrderStockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /** The shop's Online branch, or null when the shop has none (no Online Store feature) */
  getOnlineBranch(db: Tx | PrismaService, consumerId: number) {
    return db.branch.findFirst({
      where: { consumer_id: consumerId, is_online: true },
      select: { id: true, name: true },
    });
  }

  /** Hours a PENDING order may hold stock in this shop */
  async holdExpiryHours(db: Tx | PrismaService, consumerId: number) {
    const row = await db.storeDeliverySetting.findUnique({
      where: { consumer_id: consumerId },
      select: { hold_expiry_hours: true },
    });
    return row?.hold_expiry_hours ?? DEFAULT_HOLD_EXPIRY_HOURS;
  }

  /**
   * Creates a PENDING online order in the Online branch and holds its stock, oldest unexpired batch first. Call it inside
   * the transaction that also numbers the order, takes payment intent and so on. When any line is short it throws an
   * `OnlineStockShortError` (a 400 with a plain message) and the caller's transaction undoes everything.
   * The shop must have an Online branch (409-style plain error otherwise).
   */
  async placeOnlineOrder(tx: Tx, input: PlaceOnlineOrderInput) {
    const branch = await this.getOnlineBranch(tx, input.consumerId);
    if (!branch) {
      throw new BadRequestException('This shop has no Online branch.');
    }
    if (!input.items.length) {
      throw new BadRequestException('An order must contain at least one item');
    }
    // The caller is a public endpoint: a bad quantity is a plain 400, never a crash or a negative hold
    const invalid = input.items.find((line) => !isQuantity(line.quantity));
    const refused = invalid
      ? []
      : await variantsRefusingDecimals(tx, input.items);
    const bad =
      invalid ?? input.items.find((line) => refused.includes(line.variant_id));
    if (bad) {
      throw new BadRequestException(
        `The quantity for product variant ${bad.variant_id} must be a whole number of 1 or more.`,
      );
    }
    const sale = await tx.sale.create({
      data: {
        ...input.sale,
        consumer_id: input.consumerId,
        branch_id: branch.id,
        user_id: input.userId ?? null,
        sale_type: 'sale',
        is_online_order: true,
        online_order_status: 'PENDING',
        stock_mode: 'HOLD_THEN_DEDUCT',
        stock_state: 'HELD',
      },
    });

    for (const line of input.items) {
      const variantBatches = await tx.inventoryBatch.findMany({
        where: { variant_id: line.variant_id, branch_id: branch.id },
      });
      const candidates = sellableBatchesFifo(variantBatches);
      const allocations = allocateFifo(candidates, line.quantity);
      if (!allocations) {
        const free = candidates.reduce(
          (sum, b) => sum + asQty(b.quantity) - asQty(b.reserved_quantity),
          0,
        );
        throw new OnlineStockShortError(line.variant_id, free, line.quantity);
      }
      const saleItem = await tx.saleItem.create({
        data: {
          sale_id: sale.id,
          variant_id: line.variant_id,
          batch_id: allocations[0].batch.id,
          quantity: line.quantity,
          unit_price: line.unit_price,
          sold_unit_price: line.sold_unit_price ?? null,
          average_discount_amount: line.average_discount_amount ?? 0,
          special_discount_amount: line.special_discount_amount ?? 0,
          promotion_discount_amount: line.promotion_discount_amount ?? 0,
          applied_promotion_id: line.applied_promotion_id ?? null,
          tax_amount: line.tax_amount ?? 0,
          line_total: line.line_total,
        },
      });
      for (const { batch, quantity } of allocations) {
        await tx.saleItemBatch.create({
          data: { sale_item_id: saleItem.id, batch_id: batch.id, quantity },
        });
        // Another order may have taken the units since they were read
        if (!(await reserveAvailableStock(tx, batch.id, quantity))) {
          throw new OnlineStockShortError(line.variant_id, 0, line.quantity);
        }
      }
    }

    if (input.meta) {
      await tx.onlineOrderMeta.create({
        data: {
          ...input.meta,
          consumer_id: input.consumerId,
          sale_id: sale.id,
        },
      });
    }
    return sale;
  }

  /**
   * Moves a (non-deleted) online order to a new status inside the caller's transaction, exactly as the Online Orders
   * screen does: the stock follows the status and the delivery-partner ledger is kept in step. A cancelled order that
   * never went out gives its hold back; a hold-expired order that is confirmed holds again or fails with a plain error.
   */
  changeStatus(
    tx: Tx,
    consumerId: number,
    saleId: number,
    userId: number | null,
    status: OnlineOrderStatus | `${OnlineOrderStatus}`,
  ) {
    return applyOnlineOrderUpdate(
      tx,
      saleId,
      consumerId,
      userId,
      { status } as Parameters<typeof applyOnlineOrderUpdate>[4],
      this.outbox,
    );
  }

  /**
   * Gives back the hold of PENDING orders older than their shop's `hold_expiry_hours` and marks them "Hold expired"
   * (`sales.hold_expired_at`). Each order is its own transaction, so one failure never blocks the rest. Safe to run twice.
   */
  async releaseExpiredHolds(now = new Date(), batchSize = 200) {
    // `created_at` is a UTC timestamp without a zone, and a Date parameter arrives as timestamptz: say UTC, or the
    // database session's own zone would shift the cut-off by its offset
    const due = await this.prisma.$queryRaw<{ id: number }[]>`
      SELECT s."id" FROM "sales" s
      LEFT JOIN "store_delivery_settings" d ON d."consumer_id" = s."consumer_id"
      WHERE s."stock_state" = 'HELD' AND s."online_order_status" = 'PENDING' AND s."deleted_at" IS NULL
        -- A customer who already paid for a web order keeps the hold (D-096); staff-made orders expire as before
        AND NOT (s."received_amount" > 0 AND EXISTS (SELECT 1 FROM "online_order_meta" m WHERE m."sale_id" = s."id" AND m."source" = 'WEB'))
        AND s."created_at" < (${now}::timestamptz AT TIME ZONE 'UTC') - make_interval(hours => COALESCE(d."hold_expiry_hours", ${DEFAULT_HOLD_EXPIRY_HOURS}::int))
      ORDER BY s."created_at" ASC, s."id" ASC
      LIMIT ${batchSize}`;
    let released = 0;
    let failed = 0;
    for (const { id } of due) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<{ id: number }[]>`
            SELECT "id" FROM "sales"
            WHERE "id" = ${id} AND "stock_state" = 'HELD' AND "online_order_status" = 'PENDING'
              AND "deleted_at" IS NULL
              AND NOT ("received_amount" > 0 AND EXISTS (SELECT 1 FROM "online_order_meta" m WHERE m."sale_id" = "sales"."id" AND m."source" = 'WEB'))
            FOR UPDATE`;
          if (!locked.length) return false; // confirmed, cancelled or deleted since the list was read
          await moveOnlineOrderStockById(
            tx,
            id,
            desiredStockState('PENDING', now),
            null,
            { reason: 'hold expired' },
          );
          await tx.sale.update({
            where: { id },
            data: { hold_expired_at: now },
          });
          return true;
        });
        if (done) released++;
      } catch (error) {
        failed++;
        this.logger.error(
          `Could not release the hold of sale ${id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { released, failed };
  }
}
