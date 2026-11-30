-- Online Store foundation (docs/online-store/PLAN.md sections 4, 5 and 27.9, Step 5a). Additive only: ten enums, thirteen
-- new tables, one column on branches (`is_online`) and one on sales (`stock_mode`). Every existing row keeps its meaning:
-- no branch is the online branch and every sale is LEGACY_DEDUCTED (stock out at once, as today). The tables stay empty until
-- a shop gets the Online Store feature (`StoreService.ensureStore`). Prisma cannot model CHECKs or partial indexes, so they
-- are added at the end of this file and `migrate diff` ignores them.

-- CreateEnum
CREATE TYPE "SaleStockMode" AS ENUM ('LEGACY_DEDUCTED', 'HOLD_THEN_DEDUCT');

-- CreateEnum
CREATE TYPE "StoreStatus" AS ENUM ('DRAFT', 'LIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "StoreSuspendedReason" AS ENUM ('PLAN', 'ADMIN');

-- CreateEnum
CREATE TYPE "StoreDomainKind" AS ENUM ('SUBDOMAIN', 'CUSTOM');

-- CreateEnum
CREATE TYPE "StoreDomainStatus" AS ENUM ('WAITING_DNS', 'CHECKING', 'LIVE', 'NEEDS_ATTENTION');

-- CreateEnum
CREATE TYPE "StorefrontVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "StoreMediaKind" AS ENUM ('PRODUCT', 'CATEGORY', 'SITE');

-- CreateEnum
CREATE TYPE "SlugEntity" AS ENUM ('PRODUCT', 'CATEGORY', 'TAG');

-- CreateEnum
CREATE TYPE "StoreFreeOverScope" AS ENUM ('ALL', 'INSIDE_DHAKA');

-- CreateEnum
CREATE TYPE "StorePaymentMethodKind" AS ENUM ('COD');

-- AlterTable
ALTER TABLE "branches" ADD COLUMN     "is_online" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "stock_mode" "SaleStockMode" NOT NULL DEFAULT 'LEGACY_DEDUCTED';

-- CreateTable
CREATE TABLE "stores" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "status" "StoreStatus" NOT NULL DEFAULT 'DRAFT',
    "suspended_reason" "StoreSuspendedReason",
    "published_version_id" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_domains" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "hostname" TEXT NOT NULL,
    "kind" "StoreDomainKind" NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "cf_hostname_id" TEXT,
    "status" "StoreDomainStatus" NOT NULL DEFAULT 'WAITING_DNS',
    "ssl_status" TEXT,
    "verification" JSONB,
    "last_checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storefront_versions" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "status" "StorefrontVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "data" JSONB NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "storefront_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_media" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "kind" "StoreMediaKind" NOT NULL,
    "cloudinary_public_id" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "bytes" INTEGER,
    "mime" TEXT,
    "alt" TEXT,
    "focal_x" DOUBLE PRECISION,
    "focal_y" DOUBLE PRECISION,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_web" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMP(3),
    "slug" TEXT NOT NULL,
    "seo_title" TEXT,
    "seo_description" TEXT,
    "web_description" TEXT,
    "size_chart_enabled" BOOLEAN NOT NULL DEFAULT false,
    "size_chart" JSONB,
    "ask_for_size" BOOLEAN NOT NULL DEFAULT false,
    "goes_well_with" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_web_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_web_images" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,
    "media_id" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "alt" TEXT,
    "variant_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_web_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_web" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "category_id" INTEGER NOT NULL,
    "slug" TEXT NOT NULL,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "cover_media_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "category_web_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tag_web" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "tag_id" INTEGER NOT NULL,
    "slug" TEXT NOT NULL,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "cover_media_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tag_web_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slug_redirects" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "entity" "SlugEntity" NOT NULL,
    "from_slug" TEXT NOT NULL,
    "to_slug" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slug_redirects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_delivery_settings" (
    "consumer_id" INTEGER NOT NULL,
    "inside_dhaka" DECIMAL(10,2) NOT NULL DEFAULT 80,
    "outside_dhaka" DECIMAL(10,2) NOT NULL DEFAULT 130,
    "free_over" DECIMAL(10,2),
    "free_over_scope" "StoreFreeOverScope" NOT NULL DEFAULT 'ALL',
    "few_left_threshold" INTEGER NOT NULL DEFAULT 5,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_delivery_settings_pkey" PRIMARY KEY ("consumer_id")
);

-- CreateTable
CREATE TABLE "store_payment_methods" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "method" "StorePaymentMethodKind" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "instructions" TEXT,
    "account_masked" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "online_order_meta" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'WEB',
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_term" TEXT,
    "utm_content" TEXT,
    "fbclid" TEXT,
    "fbc" TEXT,
    "fbp" TEXT,
    "consent" JSONB,
    "landing_path" TEXT,
    "event_id" TEXT,
    "payment_method" "StorePaymentMethodKind" NOT NULL DEFAULT 'COD',
    "payment_ref" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "online_order_meta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "user_id" INTEGER,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "diff" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stores_consumer_id_key" ON "stores"("consumer_id");

-- CreateIndex
CREATE UNIQUE INDEX "stores_published_version_id_key" ON "stores"("published_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_domains_hostname_key" ON "store_domains"("hostname");

-- CreateIndex
CREATE INDEX "store_domains_consumer_id_idx" ON "store_domains"("consumer_id");

-- CreateIndex
CREATE INDEX "storefront_versions_consumer_id_status_published_at_idx" ON "storefront_versions"("consumer_id", "status", "published_at");

-- CreateIndex
CREATE UNIQUE INDEX "store_media_consumer_id_cloudinary_public_id_key" ON "store_media"("consumer_id", "cloudinary_public_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_web_product_id_key" ON "product_web"("product_id");

-- CreateIndex
CREATE INDEX "product_web_consumer_id_is_published_idx" ON "product_web"("consumer_id", "is_published");

-- CreateIndex
CREATE UNIQUE INDEX "product_web_consumer_id_slug_key" ON "product_web"("consumer_id", "slug");

-- CreateIndex
CREATE INDEX "product_web_images_consumer_id_product_id_position_idx" ON "product_web_images"("consumer_id", "product_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "product_web_images_consumer_id_product_id_media_id_key" ON "product_web_images"("consumer_id", "product_id", "media_id");

-- CreateIndex
CREATE UNIQUE INDEX "category_web_category_id_key" ON "category_web"("category_id");

-- CreateIndex
CREATE UNIQUE INDEX "category_web_consumer_id_slug_key" ON "category_web"("consumer_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "tag_web_tag_id_key" ON "tag_web"("tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "tag_web_consumer_id_slug_key" ON "tag_web"("consumer_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "slug_redirects_consumer_id_entity_from_slug_key" ON "slug_redirects"("consumer_id", "entity", "from_slug");

-- CreateIndex
CREATE UNIQUE INDEX "store_payment_methods_consumer_id_method_key" ON "store_payment_methods"("consumer_id", "method");

-- CreateIndex
CREATE UNIQUE INDEX "online_order_meta_sale_id_key" ON "online_order_meta"("sale_id");

-- CreateIndex
CREATE INDEX "online_order_meta_consumer_id_created_at_idx" ON "online_order_meta"("consumer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "online_order_meta_consumer_id_idempotency_key_key" ON "online_order_meta"("consumer_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "store_audit_logs_consumer_id_created_at_idx" ON "store_audit_logs"("consumer_id", "created_at");

-- AddForeignKey
ALTER TABLE "stores" ADD CONSTRAINT "stores_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stores" ADD CONSTRAINT "stores_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "storefront_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_domains" ADD CONSTRAINT "store_domains_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storefront_versions" ADD CONSTRAINT "storefront_versions_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storefront_versions" ADD CONSTRAINT "storefront_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_media" ADD CONSTRAINT "store_media_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_media" ADD CONSTRAINT "store_media_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web" ADD CONSTRAINT "product_web_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web" ADD CONSTRAINT "product_web_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web_images" ADD CONSTRAINT "product_web_images_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web_images" ADD CONSTRAINT "product_web_images_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web_images" ADD CONSTRAINT "product_web_images_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "store_media"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_web_images" ADD CONSTRAINT "product_web_images_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_web" ADD CONSTRAINT "category_web_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_web" ADD CONSTRAINT "category_web_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_web" ADD CONSTRAINT "category_web_cover_media_id_fkey" FOREIGN KEY ("cover_media_id") REFERENCES "store_media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_web" ADD CONSTRAINT "tag_web_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_web" ADD CONSTRAINT "tag_web_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_web" ADD CONSTRAINT "tag_web_cover_media_id_fkey" FOREIGN KEY ("cover_media_id") REFERENCES "store_media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slug_redirects" ADD CONSTRAINT "slug_redirects_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_delivery_settings" ADD CONSTRAINT "store_delivery_settings_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_payment_methods" ADD CONSTRAINT "store_payment_methods_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_order_meta" ADD CONSTRAINT "online_order_meta_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_order_meta" ADD CONSTRAINT "online_order_meta_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_audit_logs" ADD CONSTRAINT "store_audit_logs_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_audit_logs" ADD CONSTRAINT "store_audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------------------------------
-- Rules Prisma cannot express
-- ---------------------------------------------------------------------------------------------------------------------

-- One online branch per shop (PLAN 27.12)
CREATE UNIQUE INDEX "branches_one_online_per_consumer" ON "branches"("consumer_id") WHERE "is_online";

-- Only a web order may hold stock instead of taking it out at once
ALTER TABLE "sales" ADD CONSTRAINT "sales_hold_only_online" CHECK ("stock_mode" = 'LEGACY_DEDUCTED' OR "is_online_order");

-- A suspended store says why, and only a suspended store does
ALTER TABLE "stores" ADD CONSTRAINT "stores_suspended_reason_matches_status" CHECK (("status" = 'SUSPENDED') = ("suspended_reason" IS NOT NULL));
ALTER TABLE "stores" ADD CONSTRAINT "stores_currency_code" CHECK ("currency" ~ '^[A-Z]{3}$');

-- Hostnames: lowercase letters, digits, dots and hyphens, at most 253 characters (INV-15)
ALTER TABLE "store_domains" ADD CONSTRAINT "store_domains_hostname_lowercase" CHECK ("hostname" = lower("hostname"));
ALTER TABLE "store_domains" ADD CONSTRAINT "store_domains_hostname_shape" CHECK (char_length("hostname") <= 253 AND "hostname" ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$');
CREATE UNIQUE INDEX "store_domains_one_primary" ON "store_domains"("consumer_id") WHERE "is_primary";
CREATE UNIQUE INDEX "store_domains_one_subdomain" ON "store_domains"("consumer_id") WHERE "kind" = 'SUBDOMAIN';

-- At most one working copy and one live version per shop; a version that went live has a publish time; content stays under 256 KB
CREATE UNIQUE INDEX "storefront_versions_one_draft" ON "storefront_versions"("consumer_id") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "storefront_versions_one_published" ON "storefront_versions"("consumer_id") WHERE "status" = 'PUBLISHED';
ALTER TABLE "storefront_versions" ADD CONSTRAINT "storefront_versions_published_at" CHECK (("status" = 'DRAFT') = ("published_at" IS NULL));
ALTER TABLE "storefront_versions" ADD CONSTRAINT "storefront_versions_data_size" CHECK (octet_length("data"::text) <= 262144);

-- Slugs are lowercase, non-empty and have no spaces or slashes
ALTER TABLE "product_web" ADD CONSTRAINT "product_web_slug_shape" CHECK ("slug" <> '' AND "slug" = lower("slug") AND "slug" !~ '[[:space:]/]');
ALTER TABLE "product_web" ADD CONSTRAINT "product_web_published_at" CHECK (NOT "is_published" OR "published_at" IS NOT NULL);
ALTER TABLE "category_web" ADD CONSTRAINT "category_web_slug_shape" CHECK ("slug" <> '' AND "slug" = lower("slug") AND "slug" !~ '[[:space:]/]');
ALTER TABLE "tag_web" ADD CONSTRAINT "tag_web_slug_shape" CHECK ("slug" <> '' AND "slug" = lower("slug") AND "slug" !~ '[[:space:]/]');
ALTER TABLE "slug_redirects" ADD CONSTRAINT "slug_redirects_differ" CHECK ("from_slug" <> "to_slug" AND "from_slug" <> '' AND "to_slug" <> '');
ALTER TABLE "product_web_images" ADD CONSTRAINT "product_web_images_position" CHECK ("position" >= 0);

-- Delivery fees are never negative
ALTER TABLE "store_delivery_settings" ADD CONSTRAINT "store_delivery_settings_non_negative" CHECK ("inside_dhaka" >= 0 AND "outside_dhaka" >= 0 AND ("free_over" IS NULL OR "free_over" >= 0) AND "few_left_threshold" >= 0);

-- An order key is a real key, not an empty string
ALTER TABLE "online_order_meta" ADD CONSTRAINT "online_order_meta_key_length" CHECK (char_length("idempotency_key") BETWEEN 8 AND 128);
