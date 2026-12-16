/**
 * Registry of plan features (docs/online-store/PLAN.md section 8.2).
 *
 * A feature is a switch (and sometimes a limit) a plan or a per-shop override turns on. The keys are strings in
 * the database (`plan_features.feature_key`, `consumer_feature_overrides.feature_key`), so adding a feature is a
 * change here only. No plan logic is hard-coded: which plan has which feature is data the super-admin edits.
 */
export const FEATURE_KEYS = {
  onlineStore: 'online_store',
  onlineStoreCustomDomains: 'online_store.custom_domains',
  onlineStoreProducts: 'online_store.products',
  onlineStorePaymentGateways: 'online_store.payment_gateways',
  messagingSms: 'messaging.sms',
  messagingEmail: 'messaging.email',
  messagingMonthlyFreeCredit: 'messaging.monthly_free_credit',
  messagingMonthlyEmailAllowance: 'messaging.monthly_email_allowance',
  campaigns: 'campaigns',
  securityTwoFactor: 'security.two_factor',
} as const;

export type FeatureKey = (typeof FEATURE_KEYS)[keyof typeof FEATURE_KEYS];

export interface FeatureDefinition {
  key: FeatureKey;
  /** Readable name, used in "Your plan doesn't include <label>." and in the editors */
  label: string;
  description: string;
  /** Section in the plan editor */
  group: string;
  /** What the limit counts; absent = the feature is a plain on/off switch */
  limitLabel?: string;
}

export const FEATURES: readonly FeatureDefinition[] = [
  {
    key: FEATURE_KEYS.onlineStore,
    label: 'Online Store',
    description: 'The shop can run its own web store.',
    group: 'Online Store',
  },
  {
    key: FEATURE_KEYS.onlineStoreCustomDomains,
    label: 'Custom domains',
    description:
      'Connect the shop’s own website address to the Online Store. The Enterprise plan has it (D-143); add it to another plan or give it to one shop as an override when it is wanted.',
    group: 'Online Store',
    limitLabel: 'Domains (blank = unlimited)',
  },
  {
    key: FEATURE_KEYS.onlineStoreProducts,
    label: 'Online Store products',
    description: 'Products that can be published on the Online Store.',
    group: 'Online Store',
    limitLabel: 'Products (blank = unlimited)',
  },
  {
    key: FEATURE_KEYS.onlineStorePaymentGateways,
    label: 'Online payment gateways',
    description: 'Payment gateways the Online Store can use at checkout.',
    group: 'Online Store',
    limitLabel: 'Gateways (blank = all)',
  },
  {
    key: FEATURE_KEYS.messagingSms,
    label: 'SMS messaging',
    description: 'Send SMS to customers.',
    group: 'Messaging',
  },
  {
    key: FEATURE_KEYS.messagingEmail,
    label: 'Email messaging',
    description: 'Send email to customers.',
    group: 'Messaging',
  },
  {
    key: FEATURE_KEYS.messagingMonthlyFreeCredit,
    label: 'Monthly free SMS credit',
    description: 'SMS credit added to the shop every month.',
    group: 'Messaging',
    limitLabel: 'Free SMS per month (blank = none set)',
  },
  {
    key: FEATURE_KEYS.messagingMonthlyEmailAllowance,
    label: 'Monthly email allowance',
    description:
      'Caps the campaign emails a shop sends in a calendar month (Asia/Dhaka). Switched off, or on with the number left blank, there is no limit.',
    group: 'Messaging',
    limitLabel: 'Campaign emails per month (blank = unlimited)',
  },
  {
    key: FEATURE_KEYS.campaigns,
    label: 'Campaigns',
    description: 'Campaigns and automations.',
    group: 'Campaigns',
  },
  {
    key: FEATURE_KEYS.securityTwoFactor,
    label: 'Two-step login',
    description: 'Two-step login for the shop’s users.',
    group: 'Security',
  },
];

const BY_KEY = new Map<string, FeatureDefinition>(
  FEATURES.map((feature) => [feature.key, feature]),
);

export const ALL_FEATURE_KEYS: readonly FeatureKey[] = FEATURES.map(
  (feature) => feature.key,
);

/**
 * Features that no plan gets by default, not even Enterprise. None at the moment: custom domains were in this list while they
 * were not offered (D-136) and are back in the Enterprise plan (D-143). The list stays so a feature can be held back again
 * without touching the seed; a super-admin can add one to a plan or give it to one shop as an override either way.
 */
export const OFF_BY_DEFAULT_FEATURE_KEYS: readonly FeatureKey[] = [];

/** What the seeded Enterprise plan holds: every feature except the ones that are off by default */
export const DEFAULT_ENTERPRISE_FEATURE_KEYS: readonly FeatureKey[] =
  ALL_FEATURE_KEYS.filter((key) => !OFF_BY_DEFAULT_FEATURE_KEYS.includes(key));

export function isFeatureKey(value: unknown): value is FeatureKey {
  return typeof value === 'string' && BY_KEY.has(value);
}

export function featureDefinition(key: string): FeatureDefinition | undefined {
  return BY_KEY.get(key);
}

/** The text used in "Your plan doesn't include <label>."; an unknown key falls back to the key itself. */
export function featureLabel(key: string): string {
  return BY_KEY.get(key)?.label ?? key;
}
