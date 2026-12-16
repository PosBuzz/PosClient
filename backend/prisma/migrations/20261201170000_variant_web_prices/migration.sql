-- Product publishing (D-093): a variant's price on the website when it differs from the regular price. Additive only.
CREATE TABLE "variant_web_prices" (
    "variant_id" INTEGER NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "variant_web_prices_pkey" PRIMARY KEY ("variant_id")
);

CREATE INDEX "variant_web_prices_consumer_id_idx" ON "variant_web_prices"("consumer_id");

ALTER TABLE "variant_web_prices" ADD CONSTRAINT "variant_web_prices_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "variant_web_prices" ADD CONSTRAINT "variant_web_prices_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Prisma cannot model CHECKs: a website price is always a real price
ALTER TABLE "variant_web_prices" ADD CONSTRAINT "variant_web_prices_positive" CHECK ("price" > 0);
