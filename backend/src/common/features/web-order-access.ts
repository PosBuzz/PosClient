import { FeatureService } from './feature.service';
import { FEATURE_KEYS } from './feature-keys';
import { GroupPermission } from './permission-catalog';

/** What a person may do with the orders placed on the website (D-110) */
export interface WebOrderAccess {
  /** Sees web orders on the Online Orders list and its figures */
  view: boolean;
  /** Changes the status of a web order */
  manage: boolean;
}

/**
 * A shop with the Online Store separates seeing web orders ("View web orders") from changing them ("Manage web orders"). A
 * shop without it (never had it, or its plan lapsed) has no such permissions to hand out, but its old web orders are still
 * on the books and the people who handled them with the Sales permission must be able to finish them: for those shops
 * Sales alone is enough, as it was before.
 * Managing includes viewing, so a role that holds only the manage key is not locked out of the list it works from.
 */
export async function webOrderAccess(
  features: Pick<FeatureService, 'has'>,
  consumerId: number,
  permissions: readonly string[] | undefined,
): Promise<WebOrderAccess> {
  const storeOn = await features.has(consumerId, FEATURE_KEYS.onlineStore);
  if (!storeOn) return { view: true, manage: true };
  const manage = Boolean(
    permissions?.includes(GroupPermission.onlineStoreOrders),
  );
  return {
    view:
      manage ||
      Boolean(permissions?.includes(GroupPermission.onlineStoreOrdersView)),
    manage,
  };
}
