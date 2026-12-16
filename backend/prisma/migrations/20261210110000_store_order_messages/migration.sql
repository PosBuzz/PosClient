-- D-111: automatic order messages of the website (cash-on-delivery order placed, online payment verified), SMS and email.
-- Additive only. Every switch is off by default; no existing shop sends anything new until its staff turn a switch on.

-- CreateTable
CREATE TABLE "store_message_settings" (
    "consumer_id" INTEGER NOT NULL,
    "cod_sms" BOOLEAN NOT NULL DEFAULT false,
    "cod_email" BOOLEAN NOT NULL DEFAULT false,
    "paid_sms" BOOLEAN NOT NULL DEFAULT false,
    "paid_email" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_message_settings_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "store_message_deliveries" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_message_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_message_deliveries_idempotency_key_key" ON "store_message_deliveries"("idempotency_key");

-- CreateIndex
CREATE INDEX "store_message_deliveries_consumer_id_sale_id_idx" ON "store_message_deliveries"("consumer_id", "sale_id");

-- AddForeignKey
ALTER TABLE "store_message_settings" ADD CONSTRAINT "store_message_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_message_deliveries" ADD CONSTRAINT "store_message_deliveries_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_message_deliveries" ADD CONSTRAINT "store_message_deliveries_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only the two kinds and two channels exist
ALTER TABLE "store_message_deliveries" ADD CONSTRAINT "store_message_deliveries_kind_check" CHECK ("kind" IN ('ORDER_PLACED', 'PAYMENT_PAID'));
ALTER TABLE "store_message_deliveries" ADD CONSTRAINT "store_message_deliveries_channel_check" CHECK ("channel" IN ('SMS', 'EMAIL'));
