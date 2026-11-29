import { FEATURE_KEYS } from './feature-keys';

/**
 * Permission catalogue: every consumer permission with its editor group, readable label and the feature (if any)
 * a shop must have for the permission to be usable (docs/online-store/PLAN.md sections 8.3, 23.7, 27.4).
 *
 * The database rows are created by migration 20261129200000_plan_features_permission_groups, completed by
 * 20261129210000_permission_any_feature_drop_two_factor_manage (any-of features; no per-user two-step permission) and
 * by the seed for development; `permission-catalog.spec.ts` and an integration test keep this file and the
 * migrated database in step.
 *
 * Keys of the new groups are dotted (`online_store.view`). They are deliberately NOT part of the
 * `ConsumerPermission` enum: that enum drives the permission matrix tests, and each key joins it when the
 * endpoints it guards exist.
 */
export const PERMISSION_MODULES = {
  POS: 'Point of sale',
  ONLINE_STORE: 'Online Store',
  MESSAGING: 'Messaging',
  CAMPAIGNS: 'Campaigns',
  SECURITY: 'Security',
} as const;

export type PermissionModule = keyof typeof PERMISSION_MODULES;

/** Keys of the permission groups that follow the POS ones; usable in `@HasPermissions([...])`. */
export const GroupPermission = {
  onlineStoreView: 'online_store.view',
  onlineStoreStorefrontEdit: 'online_store.storefront.edit',
  onlineStoreProductsEdit: 'online_store.products.edit',
  onlineStorePublish: 'online_store.publish',
  onlineStoreSeo: 'online_store.seo',
  onlineStoreMarketing: 'online_store.marketing',
  onlineStoreOffers: 'online_store.offers',
  onlineStoreOrders: 'online_store.orders',
  onlineStoreSettings: 'online_store.settings',
  onlineStorePayments: 'online_store.payments',
  onlineStoreSecrets: 'online_store.secrets',
  messagingView: 'messaging.view',
  messagingSend: 'messaging.send',
  messagingTemplates: 'messaging.templates',
  messagingSettings: 'messaging.settings',
  messagingBilling: 'messaging.billing',
  campaignsView: 'campaigns.view',
  campaignsCreate: 'campaigns.create',
  campaignsSend: 'campaigns.send',
} as const;

export type GroupPermissionKey =
  (typeof GroupPermission)[keyof typeof GroupPermission];

export interface PermissionDefinition {
  action: string;
  module: PermissionModule;
  label: string;
  description: string;
  /** null = no feature needed */
  featureKey: string | null;
  /** More features that also unlock the permission: the shop needs `featureKey` OR any of these */
  altFeatureKeys: string[];
}

const pos = (
  action: string,
  label: string,
  description: string,
): PermissionDefinition => ({
  action,
  module: 'POS',
  label,
  description,
  featureKey: null,
  altFeatureKeys: [],
});

export const POS_PERMISSIONS: readonly PermissionDefinition[] = [
  pos('profile', 'Profile', 'Own profile, password and security actions.'),
  pos(
    'companyProfile',
    'Company Profile',
    'View and update the business profile.',
  ),
  pos(
    'users',
    'Users & Roles',
    'Manage staff accounts and roles. Admin-level.',
  ),
  pos('branches', 'Branches', 'Manage branches and branch setup.'),
  pos('add_product', 'Add Product', 'Create products and their setup records.'),
  pos(
    'view_product',
    'View Product',
    'See the product catalogue and product details.',
  ),
  pos('edit_product', 'Edit Product', 'Update products and their setup data.'),
  pos(
    'delete_product',
    'Delete Product',
    'Delete products and deletable setup records.',
  ),
  pos('product_audit', 'Product Audit', 'Review product audit history.'),
  pos(
    'inventory_batches',
    'Inventory',
    'Manage stock batches, stock reports and purchase payments.',
  ),
  pos(
    'inventory_transfer',
    'Inventory Transfer',
    'Move stock between branches.',
  ),
  pos('inventory_adjustment', 'Inventory Adjustment', 'Correct stock counts.'),
  pos('vendors', 'Vendors', 'Create and manage vendors.'),
  pos(
    'sales',
    'Sales',
    'Run the POS sales workflow, returns and due payments.',
  ),
  pos(
    'quotations',
    'Quotations',
    'Create, view, update and convert quotations.',
  ),
  pos('customers', 'Customers', 'Manage customers and reward points.'),
  pos(
    'receipt_settings',
    'Receipt & Printer Settings',
    'Configure receipts and printers.',
  ),
  pos(
    'business_insights',
    'Business Insights',
    'Sales figures, targets, costs and business reports.',
  ),
  pos('support', 'Support', 'Raise and follow support tickets with PosBuzz.'),
];

const gated = (
  action: string,
  module: PermissionModule,
  featureKey: string,
  label: string,
  description: string,
  altFeatureKeys: string[] = [],
): PermissionDefinition => ({
  action,
  module,
  label,
  description,
  featureKey,
  altFeatureKeys,
});

const STORE = FEATURE_KEYS.onlineStore;

export const ONLINE_STORE_PERMISSIONS: readonly PermissionDefinition[] = [
  gated(
    GroupPermission.onlineStoreView,
    'ONLINE_STORE',
    STORE,
    'View Online Store',
    'See the Online Store menu and dashboards (read-only).',
  ),
  gated(
    GroupPermission.onlineStoreStorefrontEdit,
    'ONLINE_STORE',
    STORE,
    'Edit storefront',
    'Home page, header, menu, look, about, chat and sections (draft).',
  ),
  gated(
    GroupPermission.onlineStoreProductsEdit,
    'ONLINE_STORE',
    STORE,
    'Edit web products',
    'Web fields of products: pictures, description, size chart, SEO, collections and tags.',
  ),
  gated(
    GroupPermission.onlineStorePublish,
    'ONLINE_STORE',
    STORE,
    'Publish',
    'Publish the site and products, restore versions.',
  ),
  gated(
    GroupPermission.onlineStoreSeo,
    'ONLINE_STORE',
    STORE,
    'SEO & Google',
    'The SEO & Google sub-menu.',
  ),
  gated(
    GroupPermission.onlineStoreMarketing,
    'ONLINE_STORE',
    STORE,
    'Marketing & Ads',
    'Marketing and ads reports.',
  ),
  gated(
    GroupPermission.onlineStoreOffers,
    'ONLINE_STORE',
    STORE,
    'Web offers',
    'Offers and promo codes for the web.',
  ),
  gated(
    GroupPermission.onlineStoreOrders,
    'ONLINE_STORE',
    STORE,
    'Web orders',
    'See and process web orders (the Sales permission still applies).',
  ),
  gated(
    GroupPermission.onlineStoreSettings,
    'ONLINE_STORE',
    STORE,
    'Store settings',
    'Delivery, couriers, alerts, store on/off and domain.',
  ),
  gated(
    GroupPermission.onlineStorePayments,
    'ONLINE_STORE',
    STORE,
    'Online payments',
    'Turn payment gateways on and off and see payment status.',
  ),
  gated(
    GroupPermission.onlineStoreSecrets,
    'ONLINE_STORE',
    STORE,
    'Gateway keys',
    'Enter or replace gateway keys and Meta/Google tokens. Admin only unless granted.',
  ),
];

/** Messaging works with SMS or email: a shop with either feature may hold the messaging permissions. */
const MESSAGING_ANY = [FEATURE_KEYS.messagingEmail];

export const MESSAGING_PERMISSIONS: readonly PermissionDefinition[] = [
  gated(
    GroupPermission.messagingView,
    'MESSAGING',
    FEATURE_KEYS.messagingSms,
    'View messaging',
    'See messages, balance and delivery status.',
    MESSAGING_ANY,
  ),
  gated(
    GroupPermission.messagingSend,
    'MESSAGING',
    FEATURE_KEYS.messagingSms,
    'Send messages',
    'Send one-off SMS or email to customers.',
    MESSAGING_ANY,
  ),
  gated(
    GroupPermission.messagingTemplates,
    'MESSAGING',
    FEATURE_KEYS.messagingSms,
    'Message templates',
    'Create and edit message templates.',
    MESSAGING_ANY,
  ),
  gated(
    GroupPermission.messagingSettings,
    'MESSAGING',
    FEATURE_KEYS.messagingSms,
    'Messaging settings',
    'Sender names, quiet hours and opt-out wording.',
    MESSAGING_ANY,
  ),
  gated(
    GroupPermission.messagingBilling,
    'MESSAGING',
    FEATURE_KEYS.messagingSms,
    'Messaging statement',
    'View the credit statement.',
    MESSAGING_ANY,
  ),
];

export const CAMPAIGN_PERMISSIONS: readonly PermissionDefinition[] = [
  gated(
    GroupPermission.campaignsView,
    'CAMPAIGNS',
    FEATURE_KEYS.campaigns,
    'View campaigns',
    'See campaigns, automations and their reports.',
  ),
  gated(
    GroupPermission.campaignsCreate,
    'CAMPAIGNS',
    FEATURE_KEYS.campaigns,
    'Create campaigns',
    'Create and edit campaigns and automations.',
  ),
  gated(
    GroupPermission.campaignsSend,
    'CAMPAIGNS',
    FEATURE_KEYS.campaigns,
    'Send campaigns',
    'Send or schedule a campaign. There is no separate approval step.',
  ),
];

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = [
  ...POS_PERMISSIONS,
  ...ONLINE_STORE_PERMISSIONS,
  ...MESSAGING_PERMISSIONS,
  ...CAMPAIGN_PERMISSIONS,
];

export function permissionDefinition(
  action: string,
): PermissionDefinition | undefined {
  return PERMISSION_CATALOG.find((p) => p.action === action);
}
