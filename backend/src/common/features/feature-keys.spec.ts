import {
  ALL_FEATURE_KEYS,
  DEFAULT_ENTERPRISE_FEATURE_KEYS,
  OFF_BY_DEFAULT_FEATURE_KEYS,
  FEATURE_KEYS,
  FEATURES,
  featureDefinition,
  featureLabel,
  isFeatureKey,
} from './feature-keys';

describe('feature registry', () => {
  it('[BE-FEAT-001] the registry holds exactly the planned feature keys, each once, with a label and a group', () => {
    expect([...ALL_FEATURE_KEYS].sort()).toEqual(
      [
        'campaigns',
        'messaging.email',
        'messaging.monthly_email_allowance',
        'messaging.monthly_free_credit',
        'messaging.sms',
        'online_store',
        'online_store.custom_domains',
        'online_store.payment_gateways',
        'online_store.products',
        'security.two_factor',
      ].sort(),
    );
    expect(new Set(ALL_FEATURE_KEYS).size).toBe(ALL_FEATURE_KEYS.length);
    expect(Object.values(FEATURE_KEYS).sort()).toEqual(
      [...ALL_FEATURE_KEYS].sort(),
    );
    for (const feature of FEATURES) {
      expect(feature.label.length).toBeGreaterThan(2);
      expect(feature.label.charAt(0)).toBe(
        feature.label.charAt(0).toUpperCase(),
      );
      expect(feature.group).toBeTruthy();
    }
  });

  it('[BE-FEAT-002] only the counted features take a limit', () => {
    expect(
      FEATURES.filter((f) => f.limitLabel)
        .map((f) => f.key)
        .sort(),
    ).toEqual([
      'messaging.monthly_email_allowance',
      'messaging.monthly_free_credit',
      'online_store.custom_domains',
      'online_store.payment_gateways',
      'online_store.products',
    ]);
  });

  it('[BE-FEAT-003] lookups: unknown keys are not features and fall back to the key as their label', () => {
    expect(isFeatureKey('online_store')).toBe(true);
    expect(isFeatureKey('nope')).toBe(false);
    expect(isFeatureKey(undefined)).toBe(false);
    expect(featureDefinition('campaigns')?.label).toBe('Campaigns');
    expect(featureDefinition('nope')).toBeUndefined();
    expect(featureLabel('online_store')).toBe('Online Store');
    expect(featureLabel('nope')).toBe('nope');
  });

  it('[BE-FEAT-004] custom domains are off by default (D-136): the seeded Enterprise plan holds every other feature and not that one', () => {
    expect([...OFF_BY_DEFAULT_FEATURE_KEYS]).toEqual([
      'online_store.custom_domains',
    ]);
    expect(DEFAULT_ENTERPRISE_FEATURE_KEYS).not.toContain(
      'online_store.custom_domains',
    );
    expect(DEFAULT_ENTERPRISE_FEATURE_KEYS).toHaveLength(
      ALL_FEATURE_KEYS.length - 1,
    );
    for (const key of ALL_FEATURE_KEYS) {
      if (key !== 'online_store.custom_domains') {
        expect(DEFAULT_ENTERPRISE_FEATURE_KEYS).toContain(key);
      }
    }
  });
});
