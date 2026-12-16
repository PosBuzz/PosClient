-- D-132: email automations beside SMS automations. Additive only: every existing automation stays an SMS automation.

-- AlterTable
ALTER TABLE "automations" ADD COLUMN "channel" "CampaignChannel" NOT NULL DEFAULT 'SMS',
ADD COLUMN "subject" TEXT;

-- An email automation has a subject; an SMS automation has none
ALTER TABLE "automations" ADD CONSTRAINT "automations_subject_check" CHECK (("channel" = 'EMAIL') = ("subject" IS NOT NULL));

-- The text of an email may be longer than an SMS: 5000 characters for email, 1000 as before for SMS
ALTER TABLE "automations" DROP CONSTRAINT "automations_body_len";
ALTER TABLE "automations" ADD CONSTRAINT "automations_body_len" CHECK (char_length("body") BETWEEN 1 AND (CASE WHEN "channel" = 'EMAIL' THEN 5000 ELSE 1000 END));

-- An email automation has no SMS sender ID
ALTER TABLE "automations" ADD CONSTRAINT "automations_email_no_sender" CHECK ("channel" = 'SMS' OR "sender_id" IS NULL);

-- AlterTable: automation mail is traced to its automation and firing, so the monthly email allowance counts it
ALTER TABLE "email_logs" ADD COLUMN "automation_id" INTEGER,
ADD COLUMN "automation_occurrence_id" BIGINT;

-- CreateIndex
CREATE INDEX "email_logs_automation_occurrence_id_idx" ON "email_logs"("automation_occurrence_id");
ALTER TABLE "automation_occurrences" ADD COLUMN "email_handed_at" TIMESTAMP(3);
