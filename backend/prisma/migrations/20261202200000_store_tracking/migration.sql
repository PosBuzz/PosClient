-- Online Store Step 10 (docs/online-store/PLAN.md 27.6): Meta Pixel, Conversions API, GA4 and campaign attribution. Additive only.
CREATE TYPE "ConversionStatus" AS ENUM ('WAITING', 'PENDING', 'SENT', 'SKIPPED', 'FAILED');

ALTER TABLE "online_order_meta" ADD COLUMN "gclid" TEXT;

CREATE TABLE "store_tracking_settings" (
  "id" SERIAL NOT NULL,
  "consumer_id" INTEGER NOT NULL,
  "meta_enabled" BOOLEAN NOT NULL DEFAULT false,
  "meta_pixel_id" TEXT,
  "capi_token_enc" TEXT,
  "capi_token_hint" TEXT,
  "meta_test_event_code" TEXT,
  "ga4_enabled" BOOLEAN NOT NULL DEFAULT false,
  "ga4_measurement_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "store_tracking_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "conversion_events" (
  "id" SERIAL NOT NULL,
  "consumer_id" INTEGER NOT NULL,
  "sale_id" INTEGER NOT NULL,
  "event_id" TEXT NOT NULL,
  "status" "ConversionStatus" NOT NULL,
  "value" DECIMAL(10,2) NOT NULL,
  "event_time" TIMESTAMP(3),
  "source_url" TEXT,
  "client_ip" TEXT,
  "client_user_agent" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "conversion_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "store_tracking_settings_consumer_id_key" ON "store_tracking_settings"("consumer_id");
CREATE UNIQUE INDEX "conversion_events_sale_id_key" ON "conversion_events"("sale_id");
CREATE INDEX "conversion_events_consumer_id_created_at_idx" ON "conversion_events"("consumer_id", "created_at");

ALTER TABLE "store_tracking_settings"
  ADD CONSTRAINT "store_tracking_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversion_events"
  ADD CONSTRAINT "conversion_events_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversion_events"
  ADD CONSTRAINT "conversion_events_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The ids end up inside the storefront's pages, so only their documented shapes are ever stored
ALTER TABLE "store_tracking_settings"
  ADD CONSTRAINT "store_tracking_pixel_id_chk" CHECK ("meta_pixel_id" IS NULL OR "meta_pixel_id" ~ '^[0-9]{5,20}$'),
  ADD CONSTRAINT "store_tracking_ga4_id_chk" CHECK ("ga4_measurement_id" IS NULL OR "ga4_measurement_id" ~ '^G-[A-Z0-9]{4,20}$'),
  ADD CONSTRAINT "store_tracking_test_code_chk" CHECK ("meta_test_event_code" IS NULL OR "meta_test_event_code" ~ '^[A-Za-z0-9_-]{2,40}$'),
  ADD CONSTRAINT "store_tracking_meta_on_chk" CHECK (NOT "meta_enabled" OR "meta_pixel_id" IS NOT NULL),
  ADD CONSTRAINT "store_tracking_ga4_on_chk" CHECK (NOT "ga4_enabled" OR "ga4_measurement_id" IS NOT NULL);

-- A finished event keeps no visitor address or browser; a sent one says when
ALTER TABLE "conversion_events"
  ADD CONSTRAINT "conversion_events_finished_clean_chk"
  CHECK ("status" IN ('WAITING', 'PENDING') OR ("client_ip" IS NULL AND "client_user_agent" IS NULL)),
  ADD CONSTRAINT "conversion_events_sent_chk" CHECK (("status" = 'SENT') = ("sent_at" IS NOT NULL));
