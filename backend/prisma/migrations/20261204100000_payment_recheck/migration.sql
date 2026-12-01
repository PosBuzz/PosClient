-- Payment recheck schedule, claimed returns and the history of checks (D-102). Additive only.
ALTER TABLE "payment_attempts" ADD COLUMN "return_claimed_paid_at" TIMESTAMP(3),
ADD COLUMN "last_scheduled_check_at" TIMESTAMP(3);

CREATE TYPE "PaymentCheckSource" AS ENUM ('RETURN', 'IPN', 'RECHECK', 'STAFF');

CREATE TABLE "payment_checks" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "source" "PaymentCheckSource" NOT NULL,
    "hint" TEXT,
    "gateway_status" TEXT NOT NULL,
    "result_status" "PaymentAttemptStatus" NOT NULL,
    "note" TEXT,
    "answer" JSONB,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_checks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "payment_checks_attempt_id_checked_at_idx" ON "payment_checks"("attempt_id", "checked_at");
CREATE INDEX "payment_checks_consumer_id_idx" ON "payment_checks"("consumer_id");
CREATE INDEX "payment_checks_checked_at_idx" ON "payment_checks"("checked_at");

ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "payment_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
