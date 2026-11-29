-- Email suppression list and send log (docs/online-store/PLAN.md section 21.1, Step 2). Additive only: two enums and two tables,
-- nothing existing is touched. Both tables stay empty until an email provider is configured.
-- CreateEnum
CREATE TYPE "EmailSuppressionReason" AS ENUM ('BOUNCED', 'COMPLAINED', 'MANUAL');

-- CreateEnum
CREATE TYPE "EmailLogStatus" AS ENUM ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED');

-- CreateTable
CREATE TABLE "email_suppressions" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "reason" "EmailSuppressionReason" NOT NULL,
    "detail" TEXT,
    "provider_email_id" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_event_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event_count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_logs" (
    "id" BIGSERIAL NOT NULL,
    "to_email" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "stream" TEXT NOT NULL DEFAULT 'transactional',
    "provider" TEXT NOT NULL,
    "provider_message_id" TEXT,
    "status" "EmailLogStatus" NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_suppressions_email_key" ON "email_suppressions"("email");

-- CreateIndex
CREATE UNIQUE INDEX "email_logs_provider_message_id_key" ON "email_logs"("provider_message_id");

-- CreateIndex
CREATE INDEX "email_logs_to_email_created_at_idx" ON "email_logs"("to_email", "created_at");
