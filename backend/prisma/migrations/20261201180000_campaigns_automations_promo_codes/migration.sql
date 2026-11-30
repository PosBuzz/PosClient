-- CreateEnum
CREATE TYPE "CampaignKind" AS ENUM ('ONE_TIME', 'PERIOD', 'RECURRING');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CampaignRunStatus" AS ENUM ('PENDING', 'EXPANDING', 'PAUSED', 'COMPLETED', 'STOPPED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "CampaignRecipientStatus" AS ENUM ('PENDING', 'ACCEPTED', 'OPTED_OUT', 'CAPPED', 'FLAGGED', 'NO_BALANCE', 'INVALID_NUMBER', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('AFTER_SALE', 'DAYS_SINCE_LAST_PURCHASE', 'DAYS_AFTER_FIRST_PURCHASE', 'BIRTHDAY', 'POINTS_REACHED', 'DUE_REMINDER', 'ORDER_STATUS');

-- CreateEnum
CREATE TYPE "AutomationStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "AutomationOccurrenceStatus" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "PromoCodeKind" AS ENUM ('SHARED', 'UNIQUE');

-- CreateEnum
CREATE TYPE "ShortLinkKind" AS ENUM ('OFFER', 'UNSUBSCRIBE');

-- CreateTable
CREATE TABLE "message_templates" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segments" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "filter" JSONB NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_settings" (
    "consumer_id" INTEGER NOT NULL,
    "attribution_days" INTEGER NOT NULL DEFAULT 7,
    "automation_minute" INTEGER NOT NULL DEFAULT 600,
    "quiet_start_minute" INTEGER,
    "quiet_end_minute" INTEGER,
    "last_scan_day" DATE,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_settings_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CampaignKind" NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "body" TEXT NOT NULL,
    "template_id" INTEGER,
    "segment_id" INTEGER,
    "sender_id" TEXT,
    "promotion_id" INTEGER,
    "unique_codes" BOOLEAN NOT NULL DEFAULT false,
    "offer_url" TEXT,
    "opt_out_link" BOOLEAN NOT NULL DEFAULT false,
    "start_at" TIMESTAMP(3),
    "end_at" TIMESTAMP(3),
    "send_minute" INTEGER,
    "recurrence" JSONB,
    "next_run_at" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_runs" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "campaign_id" INTEGER NOT NULL,
    "scheduled_for" TIMESTAMP(3) NOT NULL,
    "status" "CampaignRunStatus" NOT NULL DEFAULT 'PENDING',
    "cursor_customer_id" INTEGER NOT NULL DEFAULT 0,
    "audience_total" INTEGER NOT NULL DEFAULT 0,
    "accepted" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "estimated_poisha" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_recipients" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "campaign_id" INTEGER NOT NULL,
    "run_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "phone" TEXT NOT NULL,
    "status" "CampaignRecipientStatus" NOT NULL DEFAULT 'PENDING',
    "sms_message_id" BIGINT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automations" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "trigger" "AutomationTrigger" NOT NULL,
    "status" "AutomationStatus" NOT NULL DEFAULT 'DRAFT',
    "params" JSONB NOT NULL,
    "delay_minutes" INTEGER NOT NULL DEFAULT 0,
    "window_start" TIMESTAMP(3),
    "window_end" TIMESTAMP(3),
    "body" TEXT NOT NULL,
    "template_id" INTEGER,
    "segment_id" INTEGER,
    "sender_id" TEXT,
    "promotion_id" INTEGER,
    "unique_codes" BOOLEAN NOT NULL DEFAULT false,
    "offer_url" TEXT,
    "opt_out_link" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_occurrences" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "automation_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "occurrence_key" TEXT NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" "AutomationOccurrenceStatus" NOT NULL DEFAULT 'PENDING',
    "detail" TEXT,
    "sms_message_id" BIGINT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "automation_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_codes" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "promotion_id" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "PromoCodeKind" NOT NULL DEFAULT 'SHARED',
    "max_redemptions" INTEGER,
    "redeemed_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "campaign_id" INTEGER,
    "automation_id" INTEGER,
    "customer_id" INTEGER,
    "phone" TEXT,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_code_redemptions" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "promo_code_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "discount" DECIMAL(10,2) NOT NULL,
    "redeemed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_code_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "short_links" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "kind" "ShortLinkKind" NOT NULL,
    "target_url" TEXT,
    "campaign_id" INTEGER,
    "automation_id" INTEGER,
    "recipient_id" BIGINT,
    "customer_id" INTEGER,
    "phone" TEXT,
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "first_clicked_at" TIMESTAMP(3),
    "last_clicked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "short_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_clicks" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "short_link_id" INTEGER NOT NULL,
    "clicked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_agent" TEXT,

    CONSTRAINT "link_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_consumer_id_name_key" ON "message_templates"("consumer_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "segments_consumer_id_name_key" ON "segments"("consumer_id", "name");

-- CreateIndex
CREATE INDEX "campaigns_status_next_run_at_idx" ON "campaigns"("status", "next_run_at");

-- CreateIndex
CREATE INDEX "campaigns_consumer_id_status_idx" ON "campaigns"("consumer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_consumer_id_name_key" ON "campaigns"("consumer_id", "name");

-- CreateIndex
CREATE INDEX "campaign_runs_status_updated_at_idx" ON "campaign_runs"("status", "updated_at");

-- CreateIndex
CREATE INDEX "campaign_runs_consumer_id_campaign_id_idx" ON "campaign_runs"("consumer_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_runs_campaign_id_scheduled_for_key" ON "campaign_runs"("campaign_id", "scheduled_for");

-- CreateIndex
CREATE INDEX "campaign_recipients_campaign_id_customer_id_idx" ON "campaign_recipients"("campaign_id", "customer_id");

-- CreateIndex
CREATE INDEX "campaign_recipients_consumer_id_phone_idx" ON "campaign_recipients"("consumer_id", "phone");

-- CreateIndex
CREATE INDEX "campaign_recipients_run_id_status_idx" ON "campaign_recipients"("run_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_recipients_run_id_phone_key" ON "campaign_recipients"("run_id", "phone");

-- CreateIndex
CREATE INDEX "automations_consumer_id_status_trigger_idx" ON "automations"("consumer_id", "status", "trigger");

-- CreateIndex
CREATE UNIQUE INDEX "automations_consumer_id_name_key" ON "automations"("consumer_id", "name");

-- CreateIndex
CREATE INDEX "automation_occurrences_status_due_at_idx" ON "automation_occurrences"("status", "due_at");

-- CreateIndex
CREATE INDEX "automation_occurrences_consumer_id_automation_id_created_at_idx" ON "automation_occurrences"("consumer_id", "automation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_occurrences_automation_id_customer_id_occurrence_key" ON "automation_occurrences"("automation_id", "customer_id", "occurrence_key");

-- CreateIndex
CREATE INDEX "promo_codes_campaign_id_idx" ON "promo_codes"("campaign_id");

-- CreateIndex
CREATE INDEX "promo_codes_automation_id_idx" ON "promo_codes"("automation_id");

-- CreateIndex
CREATE INDEX "promo_codes_promotion_id_idx" ON "promo_codes"("promotion_id");

-- CreateIndex
CREATE UNIQUE INDEX "promo_codes_consumer_id_code_key" ON "promo_codes"("consumer_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "promo_code_redemptions_sale_id_key" ON "promo_code_redemptions"("sale_id");

-- CreateIndex
CREATE INDEX "promo_code_redemptions_promo_code_id_idx" ON "promo_code_redemptions"("promo_code_id");

-- CreateIndex
CREATE INDEX "promo_code_redemptions_consumer_id_redeemed_at_idx" ON "promo_code_redemptions"("consumer_id", "redeemed_at");

-- CreateIndex
CREATE UNIQUE INDEX "short_links_token_key" ON "short_links"("token");

-- CreateIndex
CREATE INDEX "short_links_campaign_id_idx" ON "short_links"("campaign_id");

-- CreateIndex
CREATE INDEX "short_links_automation_id_idx" ON "short_links"("automation_id");

-- CreateIndex
CREATE INDEX "short_links_consumer_id_customer_id_idx" ON "short_links"("consumer_id", "customer_id");

-- CreateIndex
CREATE INDEX "link_clicks_short_link_id_clicked_at_idx" ON "link_clicks"("short_link_id", "clicked_at");

-- CreateIndex
CREATE INDEX "link_clicks_consumer_id_clicked_at_idx" ON "link_clicks"("consumer_id", "clicked_at");

-- AddForeignKey
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "segments" ADD CONSTRAINT "segments_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_settings" ADD CONSTRAINT "campaign_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_runs" ADD CONSTRAINT "campaign_runs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_runs" ADD CONSTRAINT "campaign_runs_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "campaign_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automations" ADD CONSTRAINT "automations_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automations" ADD CONSTRAINT "automations_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automations" ADD CONSTRAINT "automations_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automations" ADD CONSTRAINT "automations_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_occurrences" ADD CONSTRAINT "automation_occurrences_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_occurrences" ADD CONSTRAINT "automation_occurrences_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_occurrences" ADD CONSTRAINT "automation_occurrences_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_code_redemptions" ADD CONSTRAINT "promo_code_redemptions_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_code_redemptions" ADD CONSTRAINT "promo_code_redemptions_promo_code_id_fkey" FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "campaign_recipients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_short_link_id_fkey" FOREIGN KEY ("short_link_id") REFERENCES "short_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CHECK constraints (Prisma cannot model them): the database refuses what the services should never write
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_body_len" CHECK (char_length("body") BETWEEN 1 AND 1000);
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_body_len" CHECK (char_length("body") BETWEEN 1 AND 1000);
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_send_minute_range" CHECK ("send_minute" IS NULL OR "send_minute" BETWEEN 0 AND 1439);
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_offer_url_http" CHECK ("offer_url" IS NULL OR "offer_url" ~ '^https?://');
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_recurring_has_rule" CHECK ("kind" <> 'RECURRING' OR "recurrence" IS NOT NULL);
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_period_has_dates" CHECK ("kind" <> 'PERIOD' OR ("start_at" IS NOT NULL AND "end_at" IS NOT NULL AND "send_minute" IS NOT NULL));
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_period_order" CHECK ("start_at" IS NULL OR "end_at" IS NULL OR "end_at" >= "start_at");
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_codes_need_promotion" CHECK (NOT "unique_codes" OR "promotion_id" IS NOT NULL);
ALTER TABLE "automations" ADD CONSTRAINT "automations_body_len" CHECK (char_length("body") BETWEEN 1 AND 1000);
ALTER TABLE "automations" ADD CONSTRAINT "automations_delay_range" CHECK ("delay_minutes" BETWEEN 0 AND 525600);
ALTER TABLE "automations" ADD CONSTRAINT "automations_window_order" CHECK ("window_start" IS NULL OR "window_end" IS NULL OR "window_end" >= "window_start");
ALTER TABLE "automations" ADD CONSTRAINT "automations_offer_url_http" CHECK ("offer_url" IS NULL OR "offer_url" ~ '^https?://');
ALTER TABLE "automations" ADD CONSTRAINT "automations_codes_need_promotion" CHECK (NOT "unique_codes" OR "promotion_id" IS NOT NULL);
ALTER TABLE "campaign_settings" ADD CONSTRAINT "campaign_settings_attribution_range" CHECK ("attribution_days" BETWEEN 1 AND 90);
ALTER TABLE "campaign_settings" ADD CONSTRAINT "campaign_settings_minutes_range" CHECK ("automation_minute" BETWEEN 0 AND 1439 AND ("quiet_start_minute" IS NULL OR "quiet_start_minute" BETWEEN 0 AND 1439) AND ("quiet_end_minute" IS NULL OR "quiet_end_minute" BETWEEN 0 AND 1439) AND (("quiet_start_minute" IS NULL) = ("quiet_end_minute" IS NULL)));
ALTER TABLE "campaign_runs" ADD CONSTRAINT "campaign_runs_counts_nonneg" CHECK ("audience_total" >= 0 AND "accepted" >= 0 AND "skipped" >= 0 AND "failed" >= 0 AND "estimated_poisha" >= 0);
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_code_shape" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$');
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_unique_single_use" CHECK ("kind" <> 'UNIQUE' OR "max_redemptions" = 1);
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_redemptions_bound" CHECK ("redeemed_count" >= 0 AND ("max_redemptions" IS NULL OR ("max_redemptions" >= 1 AND "redeemed_count" <= "max_redemptions")));
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_token_shape" CHECK ("token" ~ '^[0-9A-Za-z]{6,32}$');
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_offer_has_target" CHECK ("kind" <> 'OFFER' OR ("target_url" IS NOT NULL AND "target_url" ~ '^https?://'));
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_unsubscribe_has_phone" CHECK ("kind" <> 'UNSUBSCRIBE' OR "phone" IS NOT NULL);
