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
  onlineStoreOrdersView: 'online_store.orders.view',
  onlineStorePaymentsView: 'online_store.payments.view',
  onlineStorePaymentsRefund: 'online_store.payments.refund',
  onlineStoreMessagesSms: 'online_store.messages.sms',
  onlineStoreMessagesEmail: 'online_store.messages.email',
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
  campaignsSendEmail: 'campaigns.send_email',
  promotionsView: 'promotions.view',
  promotionsManage: 'promotions.manage',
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
  // Added by migration 20261210100000_split_store_permissions (D-110). Applying a promotion at the counter needs only `sales`.
  pos(
    GroupPermission.promotionsView,
    'View promotions',
    'See the list of promotions, their rules and the sales that used them. Applying a promotion at the counter needs only Sales.',
  ),
  pos(
    GroupPermission.promotionsManage,
    'Manage promotions',
    'Create, change, switch off and delete promotions. A promotion that applies on the website also needs Web offers.',
  ),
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
    'Edit SEO & Google',
    'Change the SEO and Google settings. Seeing the SEO screen needs only View Online Store.',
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
    'Create, change or delete a promotion that applies on the website (an automatic promotion on all branches or on the Online branch). It is needed in addition to Manage promotions.',
  ),
  gated(
    GroupPermission.onlineStoreOrders,
    'ONLINE_STORE',
    STORE,
    'Manage web orders',
    'Change the status of web orders, verify send-money payments, ask the gateway again about a payment and block phone numbers. Needs View web orders (and Sales on the Online Orders screen).',
  ),
  gated(
    GroupPermission.onlineStoreOrdersView,
    'ONLINE_STORE',
    STORE,
    'View web orders',
    'See web orders on the Online Orders screen and the list of blocked phone numbers. Without it a person sees only the online orders staff entered by hand.',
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
    'Manage online payments',
    'Turn payment gateways and send-money methods on and off, rename them and run the connection test. Keys need Gateway keys. Needs View online payments.',
  ),
  gated(
    GroupPermission.onlineStorePaymentsView,
    'ONLINE_STORE',
    STORE,
    'View online payments',
    'Open the Payments screen (read-only) and the payment window of a web order: attempts, checks and refunds.',
  ),
  gated(
    GroupPermission.onlineStorePaymentsRefund,
    'ONLINE_STORE',
    STORE,
    'Refund online payments',
    'Refund an online payment to the customer, or send a refund again. Needs View online payments.',
  ),
  gated(
    GroupPermission.onlineStoreSecrets,
    'ONLINE_STORE',
    STORE,
    'Gateway keys',
    'Enter or replace gateway keys and Meta/Google tokens. Admin only unless granted.',
  ),
];

const MSG_SMS = FEATURE_KEYS.messagingSms;
const MSG_EMAIL = FEATURE_KEYS.messagingEmail;

export const ORDER_MESSAGE_PERMISSIONS: readonly PermissionDefinition[] = [
  gated(
    GroupPermission.onlineStoreMessagesSms,
    'ONLINE_STORE',
    MSG_SMS,
    'Order SMS switches',
    'Switch the automatic order-placed SMS and payment-received SMS of the website on or off. They cost SMS credit.',
  ),
  gated(
    GroupPermission.onlineStoreMessagesEmail,
    'ONLINE_STORE',
    MSG_EMAIL,
    'Order email switches',
    'Switch the automatic order-placed email and payment-received email of the website on or off.',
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
    'Send or schedule an SMS campaign. There is no separate approval step.',
  ),
  gated(
    GroupPermission.campaignsSendEmail,
    'CAMPAIGNS',
    FEATURE_KEYS.campaigns,
    'Send email campaigns',
    'Send or schedule an email campaign. The shop also needs the email feature.',
  ),
];

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = [
  ...POS_PERMISSIONS,
  ...ONLINE_STORE_PERMISSIONS,
  ...ORDER_MESSAGE_PERMISSIONS,
  ...MESSAGING_PERMISSIONS,
  ...CAMPAIGN_PERMISSIONS,
];

/** The features of which a permission needs any one (its own feature and alternatives); empty = none */
export function permissionFeatureNeeds(
  definition: PermissionDefinition,
): string[] {
  return definition.featureKey
    ? [definition.featureKey, ...definition.altFeatureKeys]
    : [];
}

export function permissionDefinition(
  action: string,
): PermissionDefinition | undefined {
  return PERMISSION_CATALOG.find((p) => p.action === action);
}
