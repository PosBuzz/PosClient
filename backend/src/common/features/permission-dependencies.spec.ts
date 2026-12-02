import { ALL_FEATURE_KEYS, isFeatureKey } from './feature-keys';
import {
  directDependents,
  findViolations,
  PERMISSION_DEPENDENCIES,
  requirementsFor,
} from './permission-dependencies';
import {
  GroupPermission,
  PERMISSION_CATALOG,
  permissionDefinition,
} from './permission-catalog';

const ACTIONS = new Set(PERMISSION_CATALOG.map((p) => p.action));
const reaches = (from: string, seen = new Set<string>()): Set<string> => {
  for (const r of PERMISSION_DEPENDENCIES[from]?.permissions ?? []) {
    for (const to of r.anyOf) {
      if (!seen.has(to)) {
        seen.add(to);
        reaches(to, seen);
      }
    }
  }
  return seen;
};

describe('permission dependencies (D-130)', () => {
  it('[BE-DEP-001] every permission and feature the table names exists, and every entry has a plain reason', () => {
    for (const [action, dep] of Object.entries(PERMISSION_DEPENDENCIES)) {
      expect(ACTIONS.has(action)).toBe(true);
      for (const r of dep.permissions) {
        expect(r.anyOf.length).toBeGreaterThan(0);
        r.anyOf.forEach((a) => expect(ACTIONS.has(a)).toBe(true));
        expect(r.reason.length).toBeGreaterThan(20);
      }
      for (const r of dep.features) {
        r.anyOf.forEach((f) => expect(isFeatureKey(f)).toBe(true));
        expect(r.reason.length).toBeGreaterThan(10);
      }
    }
    expect(ALL_FEATURE_KEYS.length).toBeGreaterThan(0);
  });

  it('[BE-DEP-002] there is no cycle and no permission needs itself', () => {
    for (const action of Object.keys(PERMISSION_DEPENDENCIES)) {
      expect(reaches(action).has(action)).toBe(false);
    }
  });

  it('[BE-DEP-003] only legacy-free groups are covered: online_store.*, messaging.*, campaigns.*, promotions.*, and their ties to sales', () => {
    for (const [action, dep] of Object.entries(PERMISSION_DEPENDENCIES)) {
      expect(action).toMatch(
        /^(online_store|messaging|campaigns|promotions)\./,
      );
      for (const r of dep.permissions) {
        r.anyOf.forEach((a) =>
          expect(a).toMatch(
            /^(online_store|messaging|campaigns|promotions)\.|^sales$/,
          ),
        );
      }
    }
  });

  it.each([
    // [permission, a requirement it must carry]
    [GroupPermission.onlineStoreOrders, GroupPermission.onlineStoreOrdersView],
    [GroupPermission.onlineStoreOrders, 'sales'],
    [GroupPermission.onlineStoreOrdersView, 'sales'],
    [
      GroupPermission.onlineStorePaymentsRefund,
      GroupPermission.onlineStorePaymentsView,
    ],
    [
      GroupPermission.onlineStorePayments,
      GroupPermission.onlineStorePaymentsView,
    ],
    [GroupPermission.onlineStoreSecrets, GroupPermission.onlineStorePayments],
    [GroupPermission.onlineStoreSecrets, GroupPermission.onlineStoreMarketing],
    [GroupPermission.onlineStoreMessagesSms, GroupPermission.onlineStoreView],
    [GroupPermission.onlineStoreOffers, GroupPermission.promotionsManage],
    [GroupPermission.promotionsManage, GroupPermission.promotionsView],
    [GroupPermission.campaignsCreate, GroupPermission.campaignsView],
    [GroupPermission.campaignsSend, GroupPermission.campaignsView],
    [GroupPermission.campaignsSendEmail, GroupPermission.campaignsView],
    [GroupPermission.messagingSend, GroupPermission.messagingView],
    [GroupPermission.messagingTemplates, GroupPermission.messagingView],
    [GroupPermission.messagingSettings, GroupPermission.messagingView],
    [GroupPermission.messagingBilling, GroupPermission.messagingView],
  ])('[BE-DEP-004] %s needs %s', (action, needed) => {
    expect(findViolations([action]).some((v) => v.anyOf.includes(needed))).toBe(
      true,
    );
    // with the requirement ticked, that requirement is no longer reported (it may bring its own)
    expect(
      findViolations([action, needed]).some(
        (v) => v.action === action && v.anyOf.includes(needed),
      ),
    ).toBe(false);
  });

  it.each(
    // every Online Store permission except the view itself needs the view, directly or through another permission
    PERMISSION_CATALOG.filter(
      (p) =>
        p.action.startsWith('online_store.') &&
        p.action !== GroupPermission.onlineStoreView &&
        // a website offer lives on the Promotions screen, so it needs Manage promotions instead
        p.action !== GroupPermission.onlineStoreOffers,
    ).map((p) => [p.action]),
  )('[BE-DEP-005] %s cannot be held without online_store.view', (action) => {
    expect(
      reaches(action).has(GroupPermission.onlineStoreView) ||
        reaches(action).has('sales'),
    ).toBe(true);
  });

  it('[BE-DEP-006] each guard pair: a permission is met by the full closure of what it needs', () => {
    for (const action of Object.keys(PERMISSION_DEPENDENCIES)) {
      const closure = [action, ...reaches(action)];
      const features = ALL_FEATURE_KEYS;
      expect(findViolations(closure, features)).toEqual([]);
    }
  });

  it('[BE-DEP-007] an "any of" requirement is met by either permission; Enterprise (everything) has no violation', () => {
    expect(
      findViolations([
        GroupPermission.onlineStoreSecrets,
        GroupPermission.onlineStoreMarketing,
        GroupPermission.onlineStoreView,
      ]),
    ).toEqual([]);
    expect(
      findViolations(
        PERMISSION_CATALOG.map((p) => p.action),
        ALL_FEATURE_KEYS,
      ),
    ).toEqual([]);
  });

  it('[BE-DEP-008] feature requirements are checked only when the features are known, and name the plan feature', () => {
    expect(
      findViolations([
        GroupPermission.campaignsSendEmail,
        GroupPermission.campaignsView,
      ]),
    ).toEqual([]);
    const v = findViolations(
      [GroupPermission.campaignsSendEmail, GroupPermission.campaignsView],
      ['campaigns'],
    );
    expect(v).toHaveLength(1);
    expect(v[0].message).toBe(
      '"Send email campaigns" needs the plan feature "Email messaging": An email campaign needs the email feature.',
    );
  });

  it('[BE-DEP-009] dependents and the catalogue payload: unticking a view lists who needs it; payload carries labels and reasons', () => {
    expect(directDependents(GroupPermission.onlineStorePaymentsView)).toEqual(
      expect.arrayContaining([
        GroupPermission.onlineStorePaymentsRefund,
        GroupPermission.onlineStorePayments,
      ]),
    );
    const dto = requirementsFor(GroupPermission.onlineStoreSecrets);
    expect(dto.permissions[0].labels).toEqual([
      permissionDefinition(GroupPermission.onlineStorePayments)?.label,
      permissionDefinition(GroupPermission.onlineStoreMarketing)?.label,
    ]);
    expect(requirementsFor('sales')).toEqual({ permissions: [], features: [] });
  });
});
