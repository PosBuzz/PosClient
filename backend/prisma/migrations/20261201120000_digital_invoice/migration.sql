-- Digital invoice (docs/online-store/PLAN.md section 24, Step 4): shop settings, the unguessable invoice link of a sale, and the claim row that keeps an invoice mail from going out twice.
-- CreateEnum
CREATE TYPE "InvoiceChannel" AS ENUM ('SMS', 'EMAIL', 'BOTH');

-- CreateTable
CREATE TABLE "invoice_settings" (
    "consumer_id" INTEGER NOT NULL,
    "enabled" BOOLEAN,
    "channel" "InvoiceChannel" NOT NULL DEFAULT 'SMS',
    "exclude_walk_in" BOOLEAN NOT NULL DEFAULT false,
    "disabled_branch_ids" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "template" TEXT,
    "sender_id" TEXT,
    "send_on_return" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "invoice_settings_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "invoice_links" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "invoice_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_deliveries" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invoice_links_sale_id_key" ON "invoice_links"("sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_links_token_key" ON "invoice_links"("token");

-- CreateIndex
CREATE INDEX "invoice_links_consumer_id_idx" ON "invoice_links"("consumer_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_deliveries_idempotency_key_key" ON "invoice_deliveries"("idempotency_key");

-- CreateIndex
CREATE INDEX "invoice_deliveries_consumer_id_sale_id_idx" ON "invoice_deliveries"("consumer_id", "sale_id");

-- AddForeignKey
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_links" ADD CONSTRAINT "invoice_links_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_links" ADD CONSTRAINT "invoice_links_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_deliveries" ADD CONSTRAINT "invoice_deliveries_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_deliveries" ADD CONSTRAINT "invoice_deliveries_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A token is at least 22 characters of base62 (PLAN 24)
ALTER TABLE "invoice_links" ADD CONSTRAINT "invoice_links_token_format" CHECK ("token" ~ '^[0-9A-Za-z]{22,64}$');
ALTER TABLE "invoice_links" ADD CONSTRAINT "invoice_links_expiry_after_creation" CHECK ("expires_at" > "created_at");
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_template_length" CHECK ("template" IS NULL OR char_length("template") BETWEEN 1 AND 400);
