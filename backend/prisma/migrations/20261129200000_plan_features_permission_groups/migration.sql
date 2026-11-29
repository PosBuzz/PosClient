-- AlterTable
ALTER TABLE "permissions" ADD COLUMN     "description" TEXT,
ADD COLUMN     "feature_key" TEXT,
ADD COLUMN     "label" TEXT,
ADD COLUMN     "module" TEXT NOT NULL DEFAULT 'POS';

-- CreateTable
CREATE TABLE "plan_features" (
    "id" SERIAL NOT NULL,
    "plan_id" INTEGER NOT NULL,
    "feature_key" TEXT NOT NULL,
    "limit_value" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "plan_features_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consumer_feature_overrides" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "feature_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "limit_value" INTEGER,
    "expires_at" TIMESTAMP(3),
    "reason" TEXT,
    "granted_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "consumer_feature_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plan_features_plan_id_feature_key_key" ON "plan_features"("plan_id", "feature_key");

-- CreateIndex
CREATE INDEX "consumer_feature_overrides_expires_at_idx" ON "consumer_feature_overrides"("expires_at");

-- CreateIndex
CREATE INDEX "consumer_feature_overrides_granted_by_id_idx" ON "consumer_feature_overrides"("granted_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "consumer_feature_overrides_consumer_id_feature_key_key" ON "consumer_feature_overrides"("consumer_id", "feature_key");

-- AddForeignKey
ALTER TABLE "plan_features" ADD CONSTRAINT "plan_features_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumer_feature_overrides" ADD CONSTRAINT "consumer_feature_overrides_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumer_feature_overrides" ADD CONSTRAINT "consumer_feature_overrides_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "super_admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Permission groups: every permission gets a group, a readable label and the feature it needs.
-- Existing actions are back-filled as POS; the new groups (Online Store, Messaging, Campaigns, Security) are inserted.
-- docs/online-store/PLAN.md sections 8.3, 23.7 and 27.4. Insert and update only: no row is removed, and no plan or role
-- receives a new permission here (the super-admin adds features and permissions to plans in the plan editor).
-- Kept in step with backend/src/common/features/permission-catalog.ts by permission-catalog.spec.ts.
INSERT INTO "permissions" ("action", "module", "label", "description", "feature_key")
VALUES
  ('profile', 'POS', 'Profile', 'Own profile, password and security actions.', NULL),
  ('companyProfile', 'POS', 'Company Profile', 'View and update the business profile.', NULL),
  ('users', 'POS', 'Users & Roles', 'Manage staff accounts and roles. Admin-level.', NULL),
  ('branches', 'POS', 'Branches', 'Manage branches and branch setup.', NULL),
  ('add_product', 'POS', 'Add Product', 'Create products and their setup records.', NULL),
  ('view_product', 'POS', 'View Product', 'See the product catalogue and product details.', NULL),
  ('edit_product', 'POS', 'Edit Product', 'Update products and their setup data.', NULL),
  ('delete_product', 'POS', 'Delete Product', 'Delete products and deletable setup records.', NULL),
  ('product_audit', 'POS', 'Product Audit', 'Review product audit history.', NULL),
  ('inventory_batches', 'POS', 'Inventory', 'Manage stock batches, stock reports and purchase payments.', NULL),
  ('inventory_transfer', 'POS', 'Inventory Transfer', 'Move stock between branches.', NULL),
  ('inventory_adjustment', 'POS', 'Inventory Adjustment', 'Correct stock counts.', NULL),
  ('vendors', 'POS', 'Vendors', 'Create and manage vendors.', NULL),
  ('sales', 'POS', 'Sales', 'Run the POS sales workflow, returns and due payments.', NULL),
  ('quotations', 'POS', 'Quotations', 'Create, view, update and convert quotations.', NULL),
  ('customers', 'POS', 'Customers', 'Manage customers and reward points.', NULL),
  ('receipt_settings', 'POS', 'Receipt & Printer Settings', 'Configure receipts and printers.', NULL),
  ('business_insights', 'POS', 'Business Insights', 'Sales figures, targets, costs and business reports.', NULL),
  ('support', 'POS', 'Support', 'Raise and follow support tickets with PosBuzz.', NULL),
  ('online_store.view', 'ONLINE_STORE', 'View Online Store', 'See the Online Store menu and dashboards (read-only).', 'online_store'),
  ('online_store.storefront.edit', 'ONLINE_STORE', 'Edit storefront', 'Home page, header, menu, look, about, chat and sections (draft).', 'online_store'),
  ('online_store.products.edit', 'ONLINE_STORE', 'Edit web products', 'Web fields of products: pictures, description, size chart, SEO, collections and tags.', 'online_store'),
  ('online_store.publish', 'ONLINE_STORE', 'Publish', 'Publish the site and products, restore versions.', 'online_store'),
  ('online_store.seo', 'ONLINE_STORE', 'SEO & Google', 'The SEO & Google sub-menu.', 'online_store'),
  ('online_store.marketing', 'ONLINE_STORE', 'Marketing & Ads', 'Marketing and ads reports.', 'online_store'),
  ('online_store.offers', 'ONLINE_STORE', 'Web offers', 'Offers and promo codes for the web.', 'online_store'),
  ('online_store.orders', 'ONLINE_STORE', 'Web orders', 'See and process web orders (the Sales permission still applies).', 'online_store'),
  ('online_store.settings', 'ONLINE_STORE', 'Store settings', 'Delivery, couriers, alerts, store on/off and domain.', 'online_store'),
  ('online_store.payments', 'ONLINE_STORE', 'Online payments', 'Turn payment gateways on and off and see payment status.', 'online_store'),
  ('online_store.secrets', 'ONLINE_STORE', 'Gateway keys', 'Enter or replace gateway keys and Meta/Google tokens. Admin only unless granted.', 'online_store'),
  ('messaging.view', 'MESSAGING', 'View messaging', 'See messages, balance and delivery status.', 'messaging.sms'),
  ('messaging.send', 'MESSAGING', 'Send messages', 'Send one-off SMS or email to customers.', 'messaging.sms'),
  ('messaging.templates', 'MESSAGING', 'Message templates', 'Create and edit message templates.', 'messaging.sms'),
  ('messaging.settings', 'MESSAGING', 'Messaging settings', 'Sender names, quiet hours and opt-out wording.', 'messaging.sms'),
  ('messaging.billing', 'MESSAGING', 'Messaging statement', 'View the credit statement.', 'messaging.sms'),
  ('campaigns.view', 'CAMPAIGNS', 'View campaigns', 'See campaigns, automations and their reports.', 'campaigns'),
  ('campaigns.create', 'CAMPAIGNS', 'Create campaigns', 'Create and edit campaigns and automations.', 'campaigns'),
  ('campaigns.send', 'CAMPAIGNS', 'Send campaigns', 'Send or schedule a campaign. There is no separate approval step.', 'campaigns'),
  ('security.two_factor.manage', 'SECURITY', 'Manage two-step login', 'Turn two-step login on or off for staff accounts.', 'security.two_factor')
ON CONFLICT ("action") DO UPDATE
SET "module" = EXCLUDED."module",
    "label" = EXCLUDED."label",
    "description" = EXCLUDED."description",
    "feature_key" = EXCLUDED."feature_key";
