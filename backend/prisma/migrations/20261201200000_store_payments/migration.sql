-- CreateEnum
CREATE TYPE "PaymentGatewayId" AS ENUM ('SSLCOMMERZ', 'BKASH');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('SANDBOX', 'LIVE');

-- CreateEnum
CREATE TYPE "PaymentGatewayStatus" AS ENUM ('NOT_SET_UP', 'TESTING', 'ON', 'NEEDS_ATTENTION');

-- CreateEnum
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('CREATED', 'REDIRECTED', 'PAID', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED', 'PARTIAL_REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentRefundStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- AlterEnum
ALTER TYPE "PaymentMethodEnum" ADD VALUE 'ONLINE_GATEWAY';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StorePaymentMethodKind" ADD VALUE 'MANUAL_BKASH';
ALTER TYPE "StorePaymentMethodKind" ADD VALUE 'MANUAL_NAGAD';
ALTER TYPE "StorePaymentMethodKind" ADD VALUE 'ONLINE';

-- AlterTable
ALTER TABLE "store_payment_methods" ADD COLUMN     "account_number" TEXT;

-- AlterTable
ALTER TABLE "store_audit_logs" ADD COLUMN     "support_name" TEXT;

-- CreateTable
CREATE TABLE "store_payment_gateways" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "gateway" "PaymentGatewayId" NOT NULL,
    "mode" "PaymentMode" NOT NULL DEFAULT 'SANDBOX',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "display_name" TEXT,
    "instructions" TEXT,
    "credentials_enc" TEXT,
    "credentials_hint" JSONB,
    "webhook_token" TEXT NOT NULL,
    "last_test_at" TIMESTAMP(3),
    "last_test_ok" BOOLEAN,
    "last_test_mode" "PaymentMode",
    "status" "PaymentGatewayStatus" NOT NULL DEFAULT 'NOT_SET_UP',
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_payment_gateways_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" TEXT NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "gateway" "PaymentGatewayId" NOT NULL,
    "mode" "PaymentMode" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'CREATED',
    "gateway_ref" TEXT,
    "gateway_txn_id" TEXT,
    "failure_reason" TEXT,
    "raw_last" JSONB,
    "verified_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_refunds" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "return_id" INTEGER,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "PaymentRefundStatus" NOT NULL DEFAULT 'PENDING',
    "gateway_ref" TEXT,
    "message" TEXT,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_tokens" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "gateway" "PaymentGatewayId" NOT NULL,
    "mode" "PaymentMode" NOT NULL,
    "token_enc" TEXT,
    "refresh_enc" TEXT,
    "expires_at" TIMESTAMP(3),
    "refreshed_at" TIMESTAMP(3),
    "window_start" TIMESTAMP(3),
    "calls_in_hour" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_logs" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "gateway" "PaymentGatewayId" NOT NULL,
    "attempt_id" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "ip" TEXT,
    "body" JSONB,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_webhook_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_support_sessions" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "granted_by_id" INTEGER,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_support_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_payment_gateways_webhook_token_key" ON "store_payment_gateways"("webhook_token");

-- CreateIndex
CREATE UNIQUE INDEX "store_payment_gateways_consumer_id_gateway_key" ON "store_payment_gateways"("consumer_id", "gateway");

-- CreateIndex
CREATE INDEX "payment_attempts_consumer_id_sale_id_idx" ON "payment_attempts"("consumer_id", "sale_id");

-- CreateIndex
CREATE INDEX "payment_attempts_status_created_at_idx" ON "payment_attempts"("status", "created_at");

-- CreateIndex
CREATE INDEX "payment_refunds_attempt_id_idx" ON "payment_refunds"("attempt_id");

-- CreateIndex
CREATE INDEX "payment_refunds_return_id_idx" ON "payment_refunds"("return_id");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_tokens_consumer_id_gateway_mode_key" ON "gateway_tokens"("consumer_id", "gateway", "mode");

-- CreateIndex
CREATE INDEX "payment_webhook_logs_consumer_id_received_at_idx" ON "payment_webhook_logs"("consumer_id", "received_at");

-- CreateIndex
CREATE INDEX "store_support_sessions_consumer_id_expires_at_idx" ON "store_support_sessions"("consumer_id", "expires_at");

-- AddForeignKey
ALTER TABLE "store_payment_gateways" ADD CONSTRAINT "store_payment_gateways_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "payment_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_tokens" ADD CONSTRAINT "gateway_tokens_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_webhook_logs" ADD CONSTRAINT "payment_webhook_logs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_support_sessions" ADD CONSTRAINT "store_support_sessions_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant-owned tables lead an index with consumer_id (BE-SCHEMA-007)
CREATE INDEX "payment_refunds_consumer_id_attempt_id_idx" ON "payment_refunds"("consumer_id", "attempt_id");

-- Raw SQL guards (not expressible in the Prisma schema)

-- A payment attempt asks for a positive amount; the gateways take 10 to 500,000 BDT, the order total decides the rest
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "gateway_tokens" ADD CONSTRAINT "gateway_tokens_calls_range" CHECK ("calls_in_hour" >= 0);

-- At most one settled attempt per order: a second payment for an order that is already paid can never become PAID
CREATE UNIQUE INDEX "payment_attempts_one_settled_per_sale"
  ON "payment_attempts" ("sale_id")
  WHERE "status" IN ('PAID', 'REFUNDED', 'PARTIAL_REFUNDED');

-- A shop's manual transaction id (bKash / Nagad "send money") pays one order only, however it is typed
CREATE UNIQUE INDEX "online_order_meta_manual_payment_ref_key"
  ON "online_order_meta" ("consumer_id", LOWER("payment_ref"))
  WHERE "payment_ref" IS NOT NULL AND "payment_method" <> 'COD';
