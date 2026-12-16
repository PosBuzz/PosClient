import { FEATURE_KEYS, featureLabel } from './feature-keys';
import {
  GroupPermission as P,
  permissionDefinition,
  permissionFeatureNeeds,
} from './permission-catalog';

/**
 * Permission dependencies (D-130): which permissions (and plan features) a permission needs to be of any use, and why.
 * It is the single source of truth for the role maker (consumer), the plan maker and the per-shop overrides (admin), and
 * it is read from the guards (`@HasPermissions`, `@RequireFeature`, service checks) and the screens of the groups
 * `online_store.*`, `messaging.*`, `campaigns.*`, `promotions.*` and their ties to `sales`.
 *
 * Every requirement is "any of": one entry `{ anyOf: [a, b] }` is met when at least one of a, b is held. A permission's
 * OWN feature (`PermissionDefinition.featureKey` and its alternatives) is enforced by the older plan checks and is not
 * repeated here; `features` lists the ADDITIONAL plan features a permission needs.
 */
export interface Requirement {
  /** Permission actions (or plan feature keys in `features`); one of them is enough */
  anyOf: readonly string[];
  /** A short plain sentence: why the permission needs it */
  reason: string;
}

export interface PermissionDependency {
  permissions: readonly Requirement[];
  features: readonly Requirement[];
}

const needs = (
  permissions: readonly Requirement[],
  features: readonly Requirement[] = [],
): PermissionDependency => ({ permissions, features });

const req = (
  anyOf: string | readonly string[],
  reason: string,
): Requirement => ({
  anyOf: typeof anyOf === 'string' ? [anyOf] : anyOf,
  reason,
});

const SEE_STORE = (what: string) =>
  req(
    P.onlineStoreView,
    `${what} is reached from the Online Store menu, which needs permission to see the Online Store.`,
  );
const SEE_MESSAGING = (what: string) =>
  req(
    P.messagingView,
    `${what} opens from the Messaging pages, which need permission to see messaging.`,
  );
const SEE_CAMPAIGNS = (what: string) =>
  req(
    P.campaignsView,
    `${what} works on the Campaigns pages, which need permission to see campaigns.`,
  );

export const PERMISSION_DEPENDENCIES: Readonly<
  Record<string, PermissionDependency>
> = {
  [P.onlineStoreStorefrontEdit]: needs([SEE_STORE('Editing the storefront')]),
  [P.onlineStoreProductsEdit]: needs([SEE_STORE('Editing web products')]),
  [P.onlineStorePublish]: needs([SEE_STORE('Publishing')]),
  [P.onlineStoreSeo]: needs([
    req(
      P.onlineStoreView,
      'The SEO screen is read with permission to see the Online Store; a person cannot open it to edit without it.',
    ),
  ]),
  [P.onlineStoreMarketing]: needs([SEE_STORE('Marketing and ads')]),
  [P.onlineStoreOffers]: needs([
    req(
      P.promotionsManage,
      'A website offer is a promotion: it is created on the Promotions screen, which needs permission to manage promotions.',
    ),
  ]),
  [P.onlineStoreOrdersView]: needs([
    req(
      'sales',
      'The Online Orders screen is part of Sales: without Sales it cannot be opened.',
    ),
  ]),
  [P.onlineStoreOrders]: needs([
    req(
      P.onlineStoreOrdersView,
      'Changing the status of a web order starts from seeing it in the list of web orders.',
    ),
    req(
      'sales',
      'The Online Orders screen where orders are managed is part of Sales.',
    ),
  ]),
  [P.onlineStoreSettings]: needs([SEE_STORE('Store settings')]),
  [P.onlineStorePaymentsView]: needs([SEE_STORE('The Payments screen')]),
  [P.onlineStorePayments]: needs([
    req(
      P.onlineStorePaymentsView,
      'Turning a payment method on or off is done on the Payments screen, which needs permission to see online payments.',
    ),
  ]),
  [P.onlineStorePaymentsRefund]: needs([
    req(
      P.onlineStorePaymentsView,
      'Seeing refund buttons needs permission to see payments: the refund button is in the payment window.',
    ),
  ]),
  [P.onlineStoreSecrets]: needs([
    req(
      [P.onlineStorePayments, P.onlineStoreMarketing],
      'Gateway keys and tokens are entered on the Payments and Marketing screens, which need permission to manage payments or marketing.',
    ),
  ]),
  [P.onlineStoreMessagesSms]: needs([SEE_STORE('The order message switches')]),
  [P.onlineStoreMessagesEmail]: needs([
    SEE_STORE('The order message switches'),
  ]),
  [P.messagingSend]: needs([SEE_MESSAGING('Sending a message')]),
  [P.messagingTemplates]: needs([SEE_MESSAGING('Message templates')]),
  [P.messagingSettings]: needs([SEE_MESSAGING('Messaging settings')]),
  [P.messagingBilling]: needs([SEE_MESSAGING('The messaging statement')]),
  [P.campaignsCreate]: needs(
    [SEE_CAMPAIGNS('Creating a campaign')],
    [
      req(
        [FEATURE_KEYS.messagingSms, FEATURE_KEYS.messagingEmail],
        'A campaign is sent by SMS or email, so the plan needs one of those.',
      ),
    ],
  ),
  [P.campaignsSend]: needs(
    [SEE_CAMPAIGNS('Sending a campaign')],
    [req(FEATURE_KEYS.messagingSms, 'An SMS campaign needs the SMS feature.')],
  ),
  [P.campaignsSendEmail]: needs(
    [SEE_CAMPAIGNS('Sending an email campaign')],
    [
      req(
        FEATURE_KEYS.messagingEmail,
        'An email campaign needs the email feature.',
      ),
    ],
  ),
  [P.promotionsManage]: needs([
    req(
      P.promotionsView,
      'Changing a promotion starts from the list of promotions, which needs permission to see promotions.',
    ),
  ]),
};

export interface Violation {
  /** The permission that is held */
  action: string;
  kind: 'permission' | 'feature';
  /** What it needs (any one of) */
  anyOf: readonly string[];
  reason: string;
  message: string;
}

const labelOf = (action: string) =>
  permissionDefinition(action)?.label ?? action;

const quoted = (list: readonly string[], label: (k: string) => string) =>
  list.length === 1
    ? `"${label(list[0])}"`
    : `one of ${list.map((k) => `"${label(k)}"`).join(' or ')}`;

/** The one sentence shown for a missing requirement, the same text in the API error and in both editors */
export function describeViolation(
  action: string,
  kind: 'permission' | 'feature',
  anyOf: readonly string[],
  reason: string,
): string {
  const what =
    kind === 'permission'
      ? quoted(anyOf, labelOf)
      : `the plan feature ${quoted(anyOf, featureLabel)}`;
  return `"${labelOf(action)}" needs ${what}: ${reason}`;
}

/**
 * Requirements of the held permissions that are not met. `features` is the feature set the holder has (a plan's
 * features, or a shop's effective features); undefined skips the feature requirements.
 */
export function findViolations(
  held: Iterable<string>,
  features?: Iterable<string>,
): Violation[] {
  const heldSet = new Set(held);
  const featureSet = features ? new Set(features) : null;
  const out: Violation[] = [];
  for (const action of heldSet) {
    const dep = PERMISSION_DEPENDENCIES[action];
    if (!dep) continue;
    for (const r of dep.permissions) {
      if (!r.anyOf.some((a) => heldSet.has(a))) {
        out.push({
          action,
          kind: 'permission',
          anyOf: r.anyOf,
          reason: r.reason,
          message: describeViolation(action, 'permission', r.anyOf, r.reason),
        });
      }
    }
    if (!featureSet) continue;
    for (const r of dep.features) {
      if (!r.anyOf.some((f) => featureSet.has(f))) {
        out.push({
          action,
          kind: 'feature',
          anyOf: r.anyOf,
          reason: r.reason,
          message: describeViolation(action, 'feature', r.anyOf, r.reason),
        });
      }
    }
  }
  return out;
}

/** Permissions that need `action` (directly): what unticking it affects */
export function directDependents(action: string): string[] {
  return Object.entries(PERMISSION_DEPENDENCIES)
    .filter(([, dep]) => dep.permissions.some((r) => r.anyOf.includes(action)))
    .map(([key]) => key);
}

/** Every plan feature a permission needs: its own (any-of) plus the table's additional ones */
export function requiredFeatureGroups(action: string): string[][] {
  const def = permissionDefinition(action);
  const own = def ? permissionFeatureNeeds(def) : [];
  return [
    ...(own.length ? [own] : []),
    ...(PERMISSION_DEPENDENCIES[action]?.features ?? []).map((r) => [
      ...r.anyOf,
    ]),
  ];
}

export interface RequirementDto {
  any_of: string[];
  /** Readable names of `any_of`, in the same order */
  labels: string[];
  reason: string;
}

/** What the catalogue APIs send with each permission, for the role maker and the plan maker */
export function requirementsFor(action: string): {
  permissions: RequirementDto[];
  features: RequirementDto[];
} {
  const dep = PERMISSION_DEPENDENCIES[action];
  return {
    permissions: (dep?.permissions ?? []).map((r) => ({
      any_of: [...r.anyOf],
      labels: r.anyOf.map(labelOf),
      reason: r.reason,
    })),
    features: (dep?.features ?? []).map((r) => ({
      any_of: [...r.anyOf],
      labels: r.anyOf.map(featureLabel),
      reason: r.reason,
    })),
  };
}

/** `requirementsFor` for a shop: the feature requirements are limited to the plan features the shop does not have */
export function shopRequirements(
  action: string,
  shopFeatures: { has(key: string): boolean },
) {
  const all = requirementsFor(action);
  return {
    permissions: all.permissions,
    features: all.features.filter(
      (r) => !r.any_of.some((f) => shopFeatures.has(f)),
    ),
  };
}
