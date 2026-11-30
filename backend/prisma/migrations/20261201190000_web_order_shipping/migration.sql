-- Web orders (D-095): where the order is delivered. Additive only.
ALTER TABLE "online_order_meta" ADD COLUMN "ship_address" TEXT,
ADD COLUMN "ship_area" TEXT,
ADD COLUMN "ship_district" TEXT,
ADD COLUMN "ship_note" TEXT;

-- Prisma cannot model CHECKs
ALTER TABLE "online_order_meta" ADD CONSTRAINT "online_order_meta_ship_area_valid" CHECK ("ship_area" IS NULL OR "ship_area" IN ('INSIDE_DHAKA', 'OUTSIDE_DHAKA'));
