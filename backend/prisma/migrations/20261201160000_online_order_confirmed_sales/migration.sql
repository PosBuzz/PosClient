-- Online orders of the Online Store count as sales from Confirmed (PLAN 27.10 and 27.11, D-091).
-- Additive: one column on sales and one table; nothing is renamed or dropped.

-- When the order's current counted spell began; NULL while it is not counted (and for every sale that counts when saved)
ALTER TABLE "sales" ADD COLUMN "confirmed_at" TIMESTAMP(3);

-- One row per spell an order was counted: added to the sales of the day it was confirmed and, when it was cancelled on a
-- later business day, taken off the sales of that day. Past days therefore never change.
CREATE TABLE "sale_revenue_periods" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL,
    "reversed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_revenue_periods_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sale_revenue_periods_consumer_id_confirmed_at_idx" ON "sale_revenue_periods"("consumer_id", "confirmed_at");
CREATE INDEX "sale_revenue_periods_consumer_id_reversed_at_idx" ON "sale_revenue_periods"("consumer_id", "reversed_at");
CREATE INDEX "sale_revenue_periods_sale_id_idx" ON "sale_revenue_periods"("sale_id");

ALTER TABLE "sale_revenue_periods" ADD CONSTRAINT "sale_revenue_periods_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sale_revenue_periods" ADD CONSTRAINT "sale_revenue_periods_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Raw rules Prisma cannot model: one open spell per order, a spell cannot end before it began, and only
-- hold-then-deduct orders carry a confirmation date.
CREATE UNIQUE INDEX "sale_revenue_periods_one_open_per_sale" ON "sale_revenue_periods"("sale_id") WHERE "reversed_at" IS NULL;
ALTER TABLE "sale_revenue_periods" ADD CONSTRAINT "sale_revenue_periods_order" CHECK ("reversed_at" IS NULL OR "reversed_at" >= "confirmed_at");
ALTER TABLE "sales" ADD CONSTRAINT "sales_confirmed_only_hold" CHECK ("confirmed_at" IS NULL OR "stock_mode" = 'HOLD_THEN_DEDUCT');

-- Existing hold-then-deduct orders were counted from the day they were saved, whatever their status: keep exactly that,
-- so no figure already reported changes. Every other sale keeps counting by its sale date and needs nothing.
UPDATE "sales" SET "confirmed_at" = "sale_date"
WHERE "stock_mode" = 'HOLD_THEN_DEDUCT' AND "sale_type" = 'sale';

INSERT INTO "sale_revenue_periods" ("consumer_id", "sale_id", "confirmed_at")
SELECT "consumer_id", "id", "sale_date" FROM "sales"
WHERE "stock_mode" = 'HOLD_THEN_DEDUCT' AND "sale_type" = 'sale';
