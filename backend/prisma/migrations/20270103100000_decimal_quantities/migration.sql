-- Quantities may have up to three decimals (1.5 kg), for units the shop marks "allow decimals". Every existing quantity is a whole
-- number and stays one: widening a whole-number column to numeric(12,3) keeps each value exactly, and the check that reserved
-- stock never passes the stock on hand keeps working.
ALTER TABLE "units" ADD COLUMN "allow_decimals" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "inventory_batches" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
ALTER TABLE "inventory_batches" ALTER COLUMN "reserved_quantity" TYPE DECIMAL(12,3) USING "reserved_quantity"::DECIMAL(12,3);
ALTER TABLE "inventory_transfer_items" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
ALTER TABLE "inventory_adjustments" ALTER COLUMN "quantity_change" TYPE DECIMAL(12,3) USING "quantity_change"::DECIMAL(12,3);
ALTER TABLE "inventory_audit_logs" ALTER COLUMN "quantity_delta" TYPE DECIMAL(12,3) USING "quantity_delta"::DECIMAL(12,3);
ALTER TABLE "inventory_audit_logs" ALTER COLUMN "quantity_after" TYPE DECIMAL(12,3) USING "quantity_after"::DECIMAL(12,3);
ALTER TABLE "sale_items" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
ALTER TABLE "sale_item_batches" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
ALTER TABLE "sale_item_batches" ALTER COLUMN "returned_quantity" TYPE DECIMAL(12,3) USING "returned_quantity"::DECIMAL(12,3);
ALTER TABLE "return_items" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
ALTER TABLE "return_exchanges" ALTER COLUMN "quantity" TYPE DECIMAL(12,3) USING "quantity"::DECIMAL(12,3);
