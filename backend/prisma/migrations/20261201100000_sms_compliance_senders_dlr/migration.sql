-- SMS Step 3b (docs/online-store/PLAN.md sections 22.3, 22.4, 23.5): sender IDs and masking requests, compliance rules (opt-outs, weekly
-- cap, banned keywords, platform sending window), delivery-report columns, the daily roll-up and the master-balance snapshots.
-- Additive only: new enums, enum values, columns with defaults and tables. Nothing existing is dropped or rewritten.

-- CreateEnum
CREATE TYPE "SmsDeliveryStatus" AS ENUM ('DELIVERED', 'UNDELIVERED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MaskingRequestStatus" AS ENUM ('SUBMITTED', 'FORWARDED', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MaskingDocumentKind" AS ENUM ('TRADE_LICENCE', 'NID_PASSPORT', 'BIN_TIN', 'SIGNED_FORM');

-- CreateEnum
CREATE TYPE "SmsOptOutSource" AS ENUM ('STOP', 'MANUAL', 'UNSUBSCRIBE_LINK');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CreditEntryKind" ADD VALUE 'FEE';
ALTER TYPE "CreditEntryKind" ADD VALUE 'FEE_REFUND';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SmsMessageStatus" ADD VALUE 'OPTED_OUT';
ALTER TYPE "SmsMessageStatus" ADD VALUE 'CAPPED';
ALTER TYPE "SmsMessageStatus" ADD VALUE 'FLAGGED';

-- AlterTable
ALTER TABLE "sms_platform_controls" ADD COLUMN     "window_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "window_end_minute" INTEGER NOT NULL DEFAULT 1200,
ADD COLUMN     "window_start_minute" INTEGER NOT NULL DEFAULT 540;

-- AlterTable
ALTER TABLE "sms_messages" ADD COLUMN     "delivered_at" TIMESTAMP(3),
ADD COLUMN     "delivery_detail" TEXT,
ADD COLUMN     "delivery_status" "SmsDeliveryStatus",
ADD COLUMN     "dlr_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dlr_next_at" TIMESTAMP(3),
ADD COLUMN     "flag_category" TEXT,
ADD COLUMN     "flag_reason" TEXT,
ADD COLUMN     "purpose" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_admin_id" INTEGER;

-- CreateTable
CREATE TABLE "sms_sender_ids" (
    "id" SERIAL NOT NULL,
    "sender" TEXT NOT NULL,
    "masked" BOOLEAN NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "created_by_admin_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_sender_ids_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_sender_assignments" (
    "id" SERIAL NOT NULL,
    "sender_ref_id" INTEGER NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "masked" BOOLEAN NOT NULL,
    "default_transactional" BOOLEAN NOT NULL DEFAULT false,
    "default_promotional" BOOLEAN NOT NULL DEFAULT false,
    "assigned_by_admin_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_sender_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_masking_requests" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "brand_name" TEXT NOT NULL,
    "status" "MaskingRequestStatus" NOT NULL DEFAULT 'SUBMITTED',
    "fee_poisha" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "admin_note" TEXT,
    "reject_reason" TEXT,
    "requested_by_user_id" INTEGER,
    "forwarded_at" TIMESTAMP(3),
    "decided_at" TIMESTAMP(3),
    "decided_by_admin_id" INTEGER,
    "sender_ref_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_masking_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_masking_documents" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER NOT NULL,
    "kind" "MaskingDocumentKind" NOT NULL,
    "url" TEXT NOT NULL,
    "public_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_masking_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_service_fees" (
    "code" TEXT NOT NULL,
    "amount_poisha" INTEGER NOT NULL DEFAULT 0,
    "updated_by_admin_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_service_fees_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "sms_opt_outs" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "phone" TEXT NOT NULL,
    "source" "SmsOptOutSource" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_shop_settings" (
    "consumer_id" INTEGER NOT NULL,
    "promo_cap_per_week" INTEGER,
    "opt_out_footer" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_shop_settings_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "sms_banned_keywords" (
    "id" SERIAL NOT NULL,
    "keyword" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_banned_keywords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_daily_stats" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "route" "SmsRoute" NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "segments" INTEGER NOT NULL DEFAULT 0,
    "charged_poisha" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "undelivered" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "no_balance" INTEGER NOT NULL DEFAULT 0,
    "held_by_rules" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_daily_stats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_master_snapshots" (
    "id" SERIAL NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "master_balance_poisha" INTEGER,
    "master_expires_at" TIMESTAMP(3),
    "shops_total_poisha" INTEGER NOT NULL,
    "alerts" TEXT[],

    CONSTRAINT "sms_master_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sms_sender_ids_sender_key" ON "sms_sender_ids"("sender");

-- CreateIndex
CREATE INDEX "sms_sender_assignments_consumer_id_idx" ON "sms_sender_assignments"("consumer_id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_sender_assignments_consumer_id_sender_ref_id_key" ON "sms_sender_assignments"("consumer_id", "sender_ref_id");

-- CreateIndex
CREATE INDEX "sms_masking_requests_consumer_id_id_idx" ON "sms_masking_requests"("consumer_id", "id");

-- CreateIndex
CREATE INDEX "sms_masking_requests_status_id_idx" ON "sms_masking_requests"("status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_masking_documents_request_id_kind_key" ON "sms_masking_documents"("request_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "sms_opt_outs_consumer_id_phone_key" ON "sms_opt_outs"("consumer_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "sms_banned_keywords_keyword_key" ON "sms_banned_keywords"("keyword");

-- CreateIndex
CREATE UNIQUE INDEX "message_daily_stats_consumer_id_day_route_key" ON "message_daily_stats"("consumer_id", "day", "route");

-- CreateIndex
CREATE INDEX "sms_master_snapshots_checked_at_idx" ON "sms_master_snapshots"("checked_at");

-- CreateIndex
CREATE INDEX "sms_messages_consumer_id_status_created_at_idx" ON "sms_messages"("consumer_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "sms_messages_consumer_id_to_number_created_at_idx" ON "sms_messages"("consumer_id", "to_number", "created_at");

-- CreateIndex
CREATE INDEX "sms_messages_status_dlr_next_at_idx" ON "sms_messages"("status", "dlr_next_at");

-- AddForeignKey
ALTER TABLE "sms_sender_assignments" ADD CONSTRAINT "sms_sender_assignments_sender_ref_id_fkey" FOREIGN KEY ("sender_ref_id") REFERENCES "sms_sender_ids"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_sender_assignments" ADD CONSTRAINT "sms_sender_assignments_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_masking_requests" ADD CONSTRAINT "sms_masking_requests_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_masking_requests" ADD CONSTRAINT "sms_masking_requests_sender_ref_id_fkey" FOREIGN KEY ("sender_ref_id") REFERENCES "sms_sender_ids"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_masking_documents" ADD CONSTRAINT "sms_masking_documents_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "sms_masking_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_opt_outs" ADD CONSTRAINT "sms_opt_outs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_shop_settings" ADD CONSTRAINT "sms_shop_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_daily_stats" ADD CONSTRAINT "message_daily_stats_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A masked sender ID belongs to one shop only (PLAN 22.3); a shop has at most one default per type
CREATE UNIQUE INDEX "sms_sender_assignments_one_masked_owner" ON "sms_sender_assignments"("sender_ref_id") WHERE "masked";
CREATE UNIQUE INDEX "sms_sender_assignments_one_default_t" ON "sms_sender_assignments"("consumer_id") WHERE "default_transactional";
CREATE UNIQUE INDEX "sms_sender_assignments_one_default_p" ON "sms_sender_assignments"("consumer_id") WHERE "default_promotional";
-- A shared sender is non-masked; a masked sender is at most 11 characters
ALTER TABLE "sms_sender_ids" ADD CONSTRAINT "sms_sender_ids_shared_not_masked" CHECK (NOT ("masked" AND "shared"));
ALTER TABLE "sms_sender_ids" ADD CONSTRAINT "sms_sender_ids_masked_length" CHECK (NOT "masked" OR char_length("sender") <= 11);
-- One open masking request per shop and brand name
CREATE UNIQUE INDEX "sms_masking_requests_one_open" ON "sms_masking_requests"("consumer_id", lower("brand_name")) WHERE "status" IN ('SUBMITTED', 'FORWARDED');
ALTER TABLE "sms_masking_requests" ADD CONSTRAINT "sms_masking_requests_fee_non_negative" CHECK ("fee_poisha" >= 0);
ALTER TABLE "sms_service_fees" ADD CONSTRAINT "sms_service_fees_non_negative" CHECK ("amount_poisha" >= 0);
ALTER TABLE "sms_shop_settings" ADD CONSTRAINT "sms_shop_settings_cap_range" CHECK ("promo_cap_per_week" IS NULL OR "promo_cap_per_week" BETWEEN 1 AND 100);
ALTER TABLE "sms_platform_controls" ADD CONSTRAINT "sms_platform_controls_window_range" CHECK ("window_start_minute" BETWEEN 0 AND 1439 AND "window_end_minute" BETWEEN 1 AND 1440 AND "window_start_minute" < "window_end_minute");

-- The masking setup fee is a dynamic price, default 0 (PLAN 27.4 Q8)
INSERT INTO "sms_service_fees" ("code", "amount_poisha", "updated_at") VALUES ('MASKING_SETUP', 0, CURRENT_TIMESTAMP);

-- Starting banned-content list (super-admin edits it): gambling, adult, political and fraud, English and Bangla
INSERT INTO "sms_banned_keywords" ("keyword", "category") VALUES
  ('casino', 'gambling'), ('betting', 'gambling'), ('jackpot', 'gambling'), ('ক্যাসিনো', 'gambling'), ('জুয়া', 'gambling'), ('বেটিং', 'gambling'),
  ('porn', 'adult'), ('escort', 'adult'), ('পর্ন', 'adult'),
  ('vote for', 'political'), ('ভোট দিন', 'political'),
  ('lottery winner', 'fraud'), ('you have won', 'fraud'), ('send your pin', 'fraud'), ('আপনি লটারি', 'fraud'), ('পিন নম্বর দিন', 'fraud');
