/**
 * Features a shop's plan can include (mirrors backend/src/common/features/feature-keys.ts).
 * The server decides what the shop has: read it with `usePlanFeatures` and never assume.
 */
export const PlanFeatures = {
  onlineStore: "online_store",
  onlineStoreCustomDomains: "online_store.custom_domains",
  onlineStoreProducts: "online_store.products",
  onlineStorePaymentGateways: "online_store.payment_gateways",
  messagingSms: "messaging.sms",
  messagingEmail: "messaging.email",
  messagingMonthlyFreeCredit: "messaging.monthly_free_credit",
  messagingMonthlyEmailAllowance: "messaging.monthly_email_allowance",
  campaigns: "campaigns",
  securityTwoFactor: "security.two_factor",
} as const;

export type PlanFeatureKey = (typeof PlanFeatures)[keyof typeof PlanFeatures];

/** Groups of permissions in the role editor, in display order. */
export const PERMISSION_MODULES: ReadonlyArray<{
  key: string;
  label: string;
}> = [
  { key: "POS", label: "Point of sale" },
  { key: "ONLINE_STORE", label: "Online Store" },
  { key: "MESSAGING", label: "Messaging" },
  { key: "CAMPAIGNS", label: "Campaigns" },
  { key: "SECURITY", label: "Security" },
];
