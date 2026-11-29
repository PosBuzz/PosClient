import { useQuery } from "@tanstack/react-query";
import { get } from "../api/crud-api";
import { endpoints } from "../api/endpoints";
import { queryKeys, queryStaleTimeMap } from "../constants/queryKeys";
import type { PlanFeatureKey } from "../constants/planFeatures";
import { useAuthStore } from "../stores/authStore";

export interface PlanFeature {
  key: string;
  label: string;
  /** null = unlimited */
  limit: number | null;
}

export interface PlanFeaturesResponse {
  features: PlanFeature[];
}

/** Pure lookups over the shop's features, so components and tests can use them without the query. */
export function featureHelpers(features: PlanFeature[] | undefined) {
  const list = features ?? [];
  return {
    features: list,
    hasFeature: (key: PlanFeatureKey | string) =>
      list.some((feature) => feature.key === key),
    /** null = unlimited, 0 = the shop does not have the feature */
    featureLimit: (key: PlanFeatureKey | string): number | null => {
      const feature = list.find((f) => f.key === key);
      return feature ? feature.limit : 0;
    },
  };
}

/**
 * The signed-in shop's effective features (its plan, changed by any per-shop override), so a menu or button can be
 * hidden or locked when the plan lacks it. This is for presentation only: the server checks the feature (and the
 * permission) again on every request. While loading, `hasFeature` is false, so gated items appear only once the
 * server has confirmed them.
 */
export function usePlanFeatures() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const query = useQuery({
    queryKey: [queryKeys.planFeatures],
    queryFn: (): Promise<PlanFeaturesResponse> => get(endpoints.features),
    staleTime: queryStaleTimeMap[queryKeys.planFeatures],
    enabled: isAuthenticated,
  });
  return {
    ...featureHelpers(query.data?.features),
    isLoading: query.isLoading,
    isError: query.isError,
  };
}
