-- D-120: cancelling a website order that has money on it needs a recorded choice (refund to the gateway, or no refund).
-- This table is that record. Additive; nothing existing changes.
CREATE TABLE "online_order_cancellations" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "user_id" INTEGER,
    "choice" TEXT NOT NULL,
    "received_amount" DECIMAL(10,2) NOT NULL,
    "refund_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "refund_id" INTEGER,
    "refund_status" TEXT,
    "points_returned" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "online_order_cancellations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "online_order_cancellations_choice_check" CHECK ("choice" IN ('REFUND_TO_GATEWAY', 'NO_REFUND')),
    CONSTRAINT "online_order_cancellations_amounts_check" CHECK ("received_amount" >= 0 AND "refund_amount" >= 0 AND "points_returned" >= 0),
    CONSTRAINT "online_order_cancellations_refund_status_check" CHECK ("refund_status" IS NULL OR "refund_status" IN ('PENDING', 'DONE', 'FAILED', 'NOT_STARTED'))
);

CREATE INDEX "online_order_cancellations_sale_id_idx" ON "online_order_cancellations"("sale_id");
CREATE INDEX "online_order_cancellations_consumer_id_created_at_idx" ON "online_order_cancellations"("consumer_id", "created_at");

ALTER TABLE "online_order_cancellations" ADD CONSTRAINT "online_order_cancellations_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "online_order_cancellations" ADD CONSTRAINT "online_order_cancellations_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;
