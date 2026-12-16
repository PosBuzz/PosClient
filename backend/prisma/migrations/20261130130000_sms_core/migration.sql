-- SMS core (docs/online-store/PLAN.md section 22, Step 3a). Additive only: four enums and nine new tables, nothing existing
-- is touched. Money is whole poisha in Int columns. All tables stay empty (except the price table and the control row seeded
-- below) until a shop is credited.

-- CreateEnum
CREATE TYPE "CreditChannel" AS ENUM ('SMS', 'EMAIL');

-- CreateEnum
CREATE TYPE "SmsRoute" AS ENUM ('MASKED_TRANSACTIONAL', 'MASKED_PROMOTIONAL', 'NONMASKED_TRANSACTIONAL', 'NONMASKED_PROMOTIONAL');

-- CreateEnum
CREATE TYPE "CreditEntryKind" AS ENUM ('TOPUP', 'ADJUSTMENT', 'FREE_MONTHLY', 'RESERVE', 'CONFIRM', 'RELEASE');

-- CreateEnum
CREATE TYPE "SmsMessageStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'UNKNOWN', 'REJECTED', 'FAILED', 'NO_BALANCE', 'BLOCKED');

-- CreateTable
CREATE TABLE "credit_balances" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "channel" "CreditChannel" NOT NULL,
    "balance_poisha" INTEGER NOT NULL DEFAULT 0,
    "reserved_poisha" INTEGER NOT NULL DEFAULT 0,
    "low_balance_threshold_poisha" INTEGER NOT NULL DEFAULT 10000,
    "low_balance_notified_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_ledger" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "channel" "CreditChannel" NOT NULL,
    "kind" "CreditEntryKind" NOT NULL,
    "delta_poisha" INTEGER NOT NULL,
    "reserved_delta_poisha" INTEGER NOT NULL DEFAULT 0,
    "balance_after_poisha" INTEGER NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "sms_message_id" BIGINT,
    "actor_admin_id" INTEGER,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_prices" (
    "route" "SmsRoute" NOT NULL,
    "price_poisha" INTEGER NOT NULL,
    "platform_fee_poisha" INTEGER NOT NULL DEFAULT 0,
    "updated_by_admin_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_prices_pkey" PRIMARY KEY ("route")
);

-- CreateTable
CREATE TABLE "sms_price_overrides" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "route" "SmsRoute" NOT NULL,
    "price_poisha" INTEGER NOT NULL,
    "platform_fee_poisha" INTEGER NOT NULL DEFAULT 0,
    "updated_by_admin_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_price_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_platform_controls" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "promotional_paused" BOOLEAN NOT NULL DEFAULT false,
    "transactional_paused" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "updated_by_admin_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_platform_controls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_shop_controls" (
    "consumer_id" INTEGER NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "updated_by_admin_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_shop_controls_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "sms_admin_audit" (
    "id" BIGSERIAL NOT NULL,
    "actor_admin_id" INTEGER,
    "action" TEXT NOT NULL,
    "consumer_id" INTEGER,
    "details" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_admin_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_messages" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "route" "SmsRoute" NOT NULL,
    "transaction_type" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "to_number" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "encoding" TEXT NOT NULL,
    "segments_estimated" INTEGER NOT NULL,
    "unit_price_poisha" INTEGER NOT NULL,
    "reserved_poisha" INTEGER NOT NULL DEFAULT 0,
    "charged_poisha" INTEGER NOT NULL DEFAULT 0,
    "status" "SmsMessageStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" TEXT,
    "trxn_id" TEXT,
    "tracking_id" TEXT,
    "sms_count" INTEGER,
    "lang_type" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_balances_consumer_id_channel_key" ON "credit_balances"("consumer_id", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "credit_ledger_idempotency_key_key" ON "credit_ledger"("idempotency_key");

-- CreateIndex
CREATE INDEX "credit_ledger_consumer_id_channel_id_idx" ON "credit_ledger"("consumer_id", "channel", "id");

-- CreateIndex
CREATE INDEX "credit_ledger_sms_message_id_idx" ON "credit_ledger"("sms_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_price_overrides_consumer_id_route_key" ON "sms_price_overrides"("consumer_id", "route");

-- CreateIndex
CREATE INDEX "sms_admin_audit_consumer_id_id_idx" ON "sms_admin_audit"("consumer_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_messages_idempotency_key_key" ON "sms_messages"("idempotency_key");

-- CreateIndex
CREATE INDEX "sms_messages_consumer_id_created_at_idx" ON "sms_messages"("consumer_id", "created_at");

-- CreateIndex
CREATE INDEX "sms_messages_status_updated_at_idx" ON "sms_messages"("status", "updated_at");

-- CreateIndex
CREATE INDEX "sms_messages_tracking_id_idx" ON "sms_messages"("tracking_id");

-- AddForeignKey
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_price_overrides" ADD CONSTRAINT "sms_price_overrides_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_shop_controls" ADD CONSTRAINT "sms_shop_controls_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_admin_audit" ADD CONSTRAINT "sms_admin_audit_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Balances never go negative (stop at zero, PLAN 27.4 Q6) and never hold a negative reservation
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_balance_non_negative" CHECK ("balance_poisha" >= 0);
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_reserved_non_negative" CHECK ("reserved_poisha" >= 0);
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_threshold_non_negative" CHECK ("low_balance_threshold_poisha" >= 0);

-- Prices are never negative
ALTER TABLE "sms_prices" ADD CONSTRAINT "sms_prices_non_negative" CHECK ("price_poisha" >= 0 AND "platform_fee_poisha" >= 0);
ALTER TABLE "sms_price_overrides" ADD CONSTRAINT "sms_price_overrides_non_negative" CHECK ("price_poisha" >= 0 AND "platform_fee_poisha" >= 0);

-- Exactly one platform control row
ALTER TABLE "sms_platform_controls" ADD CONSTRAINT "sms_platform_controls_single_row" CHECK ("id" = 1);

-- The ledger and the admin audit are append-only: an UPDATE is refused, and the application never deletes. Only erasing a
-- whole shop (the tenant purge, or a cascade from the shop) removes rows, so DELETE is not blocked.
CREATE FUNCTION "sms_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "credit_ledger_append_only_trg" BEFORE UPDATE ON "credit_ledger"
  FOR EACH ROW EXECUTE FUNCTION "sms_append_only"();
CREATE TRIGGER "sms_admin_audit_append_only_trg" BEFORE UPDATE ON "sms_admin_audit"
  FOR EACH ROW EXECUTE FUNCTION "sms_append_only"();

-- Starting prices, in poisha per segment (PLAN 22.2: about 0.25 non-masked promotional, 0.52 to 0.60 masked, plus the
-- 0.06 central platform fee). Transactional rates are not public, so these are placeholders: super-admin sets the real
-- prices in the price table before the first live send.
INSERT INTO "sms_prices" ("route", "price_poisha", "platform_fee_poisha", "updated_at") VALUES
  ('NONMASKED_PROMOTIONAL', 25, 6, CURRENT_TIMESTAMP),
  ('NONMASKED_TRANSACTIONAL', 40, 6, CURRENT_TIMESTAMP),
  ('MASKED_PROMOTIONAL', 60, 6, CURRENT_TIMESTAMP),
  ('MASKED_TRANSACTIONAL', 60, 6, CURRENT_TIMESTAMP);

INSERT INTO "sms_platform_controls" ("id", "promotional_paused", "transactional_paused", "updated_at") VALUES (1, false, false, CURRENT_TIMESTAMP);
