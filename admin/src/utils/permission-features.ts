/** What a permission needs from the plan: `feature_key`, or any one of `alt_feature_keys` (messaging: SMS or email). */
interface FeatureGated {
  feature_key: string | null;
  alt_feature_keys?: string[] | null;
}

/** True when the plan's features include what the permission needs (any one of them), or it needs none. */
export function permissionAvailable(
  permission: FeatureGated,
  featureKeys: Iterable<string>,
): boolean {
  if (!permission.feature_key) return true;
  const on = new Set(featureKeys);
  return [permission.feature_key, ...(permission.alt_feature_keys ?? [])].some(
    (key) => on.has(key),
  );
}
