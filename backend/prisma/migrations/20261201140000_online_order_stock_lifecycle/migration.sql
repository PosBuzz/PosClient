-- Online order stock lifecycle (docs/online-store/PLAN.md section 27.9, Step 5b). Additive only. Every existing sale keeps
-- stock_mode LEGACY_DEDUCTED and a null stock_state, so nothing that exists today changes meaning.

-- CreateEnum
CREATE TYPE "SaleStockState" AS ENUM ('HELD', 'OUT', 'NONE');

-- AlterEnum
ALTER TYPE "InventoryEventType" ADD VALUE 'ONLINE_RESTOCK_IN';

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "stock_state" "SaleStockState",
ADD COLUMN     "hold_expired_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "store_delivery_settings" ADD COLUMN     "hold_expiry_hours" INTEGER NOT NULL DEFAULT 48;

-- A held order has a stock state and a legacy order has none; only a held-mode order can have an expired hold
ALTER TABLE "sales" ADD CONSTRAINT "sales_stock_state_matches_mode" CHECK (("stock_mode" = 'HOLD_THEN_DEDUCT') = ("stock_state" IS NOT NULL));
ALTER TABLE "sales" ADD CONSTRAINT "sales_hold_expired_only_held_mode" CHECK ("hold_expired_at" IS NULL OR "stock_mode" = 'HOLD_THEN_DEDUCT');

ALTER TABLE "store_delivery_settings" ADD CONSTRAINT "store_delivery_settings_hold_expiry_hours_range" CHECK ("hold_expiry_hours" BETWEEN 1 AND 720);

-- INV-17 on the database: a batch never reserves more than it holds, and never a negative amount. NOT VALID keeps an old
-- inconsistent batch (if any) from blocking this migration; every write from now on is checked.
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_reserved_within_quantity" CHECK ("reserved_quantity" >= 0 AND "reserved_quantity" <= "quantity") NOT VALID;

-- The hold-expiry job looks only at orders that still hold stock and are still PENDING
CREATE INDEX "sales_pending_holds_idx" ON "sales" ("created_at") WHERE "stock_state" = 'HELD' AND "online_order_status" = 'PENDING' AND "deleted_at" IS NULL;
