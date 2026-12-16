import type { FeatureDefinition } from "../plans/_FeaturesInput";

/** One override as GET /admin/consumers/:id/feature-overrides returns it. */
export interface FeatureOverride {
  id: number;
  feature_key: string;
  enabled: boolean;
  limit_value: number | null;
  expires_at: string | null;
  /** The expiry has passed: the plan decides again, the row is only kept for the record */
  expired: boolean;
  reason: string | null;
  granted_by: { id: number; name: string } | null;
  updated_at: string;
}

export interface ConsumerFeaturesResponse {
  definitions: FeatureDefinition[];
  plan: {
    id: number;
    name: string;
    features: { key: string; limit: number | null }[];
  };
  overrides: FeatureOverride[];
  effective: {
    key: string;
    limit: number | null;
    source: "plan" | "override";
  }[];
}

export interface FeatureRow {
  definition: FeatureDefinition;
  plan: { included: boolean; limit: number | null };
  override: FeatureOverride | null;
  /** What the shop actually has now (an unexpired override replaces the plan's row) */
  effective: {
    on: boolean;
    limit: number | null;
    source: "plan" | "override" | "none";
  };
}

/** Every registered feature with the plan's value, the shop's override and the resulting effective value. */
export function buildFeatureRows(data: ConsumerFeaturesResponse): FeatureRow[] {
  return data.definitions.map((definition) => {
    const planRow = data.plan.features.find((f) => f.key === definition.key);
    const effective = data.effective.find((f) => f.key === definition.key);
    return {
      definition,
      plan: { included: !!planRow, limit: planRow?.limit ?? null },
      override:
        data.overrides.find((o) => o.feature_key === definition.key) ?? null,
      effective: effective
        ? { on: true, limit: effective.limit, source: effective.source }
        : { on: false, limit: null, source: "none" },
    };
  });
}

/** "Unlimited" or the number, for features that take a limit; empty for plain on/off features. */
export function limitText(
  definition: FeatureDefinition,
  limit: number | null,
): string {
  if (!definition.limitLabel) return "";
  return limit === null ? "unlimited" : `limit ${limit}`;
}
