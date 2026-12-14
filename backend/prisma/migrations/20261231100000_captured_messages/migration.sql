-- D-140: the staging "capture" providers keep what they would have sent, for the super-admin Message preview page. Additive only.

-- CreateTable
CREATE TABLE "captured_messages" (
    "id" BIGSERIAL NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "subject" TEXT,
    "body_text" TEXT NOT NULL,
    "body_html" TEXT,
    "from_address" TEXT,
    "reply_to" TEXT,
    "kind" TEXT,
    "stream" TEXT,
    "consumer_id" INTEGER,
    "provider_message_id" TEXT,
    "sms_segments" INTEGER,
    "sms_encoding" TEXT,
    "headers" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "captured_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "captured_messages_created_at_idx" ON "captured_messages"("created_at");

-- CreateIndex
CREATE INDEX "captured_messages_recipient_created_at_idx" ON "captured_messages"("recipient", "created_at");

-- CreateIndex
CREATE INDEX "captured_messages_provider_message_id_idx" ON "captured_messages"("provider_message_id");

-- CreateIndex
CREATE INDEX "captured_messages_consumer_id_created_at_idx" ON "captured_messages"("consumer_id", "created_at");

-- AddForeignKey: a shop's kept messages go with the shop
ALTER TABLE "captured_messages" ADD CONSTRAINT "captured_messages_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
