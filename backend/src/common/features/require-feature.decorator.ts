import { SetMetadata } from '@nestjs/common';
import { FeatureKey } from './feature-keys';
import { REQUIRED_FEATURE } from './feature-metadata';

/**
 * Marks a consumer route (or a whole controller) as part of a plan feature. `FeatureGuard` then refuses the request
 * with 403 "Your plan doesn't include <feature>." unless the signed-in shop's plan, or an unexpired override,
 * includes the feature. The check runs on every request, so turning a feature off takes effect even for a login
 * token that was issued before.
 *
 * Give several features when any one is enough, e.g. `@RequireFeature(FEATURE_KEYS.messagingSms, FEATURE_KEYS.messagingEmail)`
 * ("Your plan doesn't include SMS messaging or Email messaging.").
 *
 * List the guard between the two others so that a shop without the feature sees the plan message first:
 *
 *   @UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
 *
 * `feature-guard-wiring.int-spec.ts` fails if a route uses `@RequireFeature` without `FeatureGuard` in that place.
 */
export const RequireFeature = (...features: [FeatureKey, ...FeatureKey[]]) =>
  SetMetadata(REQUIRED_FEATURE, features.length === 1 ? features[0] : features);
