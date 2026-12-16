-- D-112: email campaigns beside SMS campaigns. Additive only: every existing campaign stays an SMS campaign.

-- CreateEnum
CREATE TYPE "CampaignChannel" AS ENUM ('SMS', 'EMAIL');

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN "channel" "CampaignChannel" NOT NULL DEFAULT 'SMS',
ADD COLUMN "subject" TEXT;

-- An email campaign has a subject; an SMS campaign has none
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_subject_check" CHECK (("channel" = 'EMAIL') = ("subject" IS NOT NULL));

-- The text of an email campaign may be longer than an SMS: 5000 characters for email, 1000 as before for SMS
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_body_len";
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_body_len" CHECK (char_length("body") BETWEEN 1 AND (CASE WHEN "channel" = 'EMAIL' THEN 5000 ELSE 1000 END));

-- AlterTable: a recipient of an email campaign has an address and no phone; every recipient has one or the other
ALTER TABLE "campaign_recipients" ADD COLUMN "email" TEXT,
ALTER COLUMN "phone" DROP NOT NULL;

ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_phone_or_email_check" CHECK ("phone" IS NOT NULL OR "email" IS NOT NULL);

-- AlterTable
ALTER TABLE "short_links" ADD COLUMN "email" TEXT;

-- AlterTable: campaign mail is traced to its campaign, so delivery, bounce and complaint results can be counted per campaign
ALTER TABLE "email_logs" ADD COLUMN "consumer_id" INTEGER,
ADD COLUMN "campaign_id" INTEGER,
ADD COLUMN "recipient_id" BIGINT;

-- CreateTable
CREATE TABLE "email_opt_outs" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "source" "SmsOptOutSource" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_recipients_run_id_email_key" ON "campaign_recipients"("run_id", "email");

-- CreateIndex
CREATE INDEX "email_logs_campaign_id_status_idx" ON "email_logs"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "email_logs_consumer_id_stream_created_at_idx" ON "email_logs"("consumer_id", "stream", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_opt_outs_consumer_id_email_key" ON "email_opt_outs"("consumer_id", "email");

-- AddForeignKey
ALTER TABLE "email_opt_outs" ADD CONSTRAINT "email_opt_outs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a shop's campaign mail log goes with the shop (the consumer purge deletes it)
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
