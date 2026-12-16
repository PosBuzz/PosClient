-- Online Store Step 8 (docs/online-store/PLAN.md 4.3, 11): custom-domain bookkeeping and the SEO & Google settings. Additive only.
ALTER TABLE "stores"
  ADD COLUMN "allow_search_engines" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "search_console_token" TEXT,
  ADD COLUMN "local_business_markup" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "preview_token_hash" TEXT,
  ADD COLUMN "preview_token_created_at" TIMESTAMP(3);

ALTER TABLE "stores"
  ADD CONSTRAINT "stores_search_console_token_chk"
  CHECK ("search_console_token" IS NULL OR "search_console_token" ~ '^[A-Za-z0-9_-]{10,120}$');

ALTER TABLE "store_domains"
  ADD COLUMN "failure_reason" TEXT,
  ADD COLUMN "went_live_at" TIMESTAMP(3),
  ADD COLUMN "suspended_at" TIMESTAMP(3),
  ADD COLUMN "suspended_by" INTEGER,
  ADD COLUMN "suspended_note" TEXT;

-- Domains that are Live today keep working: they went live when they were made
UPDATE "store_domains" SET "went_live_at" = "created_at" WHERE "status" = 'LIVE';

-- A suspended domain is never the primary host
ALTER TABLE "store_domains"
  ADD CONSTRAINT "store_domains_suspended_not_primary_chk"
  CHECK ("suspended_at" IS NULL OR NOT "is_primary");

CREATE INDEX "store_domains_status_last_checked_at_idx" ON "store_domains"("status", "last_checked_at");
