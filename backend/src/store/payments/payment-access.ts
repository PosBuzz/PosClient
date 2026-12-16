import { GroupPermission } from '../../common/features/permission-catalog';

/** What the person looking at an order's payment window may do (D-110); the window shows only those actions */
export interface PaymentAccess {
  /** Verify a send-money payment and ask the gateway again (needs "Manage web orders") */
  manage_order: boolean;
  /** Refund, or send a refund again (needs "Refund online payments") */
  refund: boolean;
}

export function paymentAccessOf(
  permissions: readonly string[] | undefined,
): PaymentAccess {
  const has = (key: string) => Boolean(permissions?.includes(key));
  return {
    manage_order: has(GroupPermission.onlineStoreOrders),
    refund: has(GroupPermission.onlineStorePaymentsRefund),
  };
}

/**
 * The server knows what the window may offer, so it does not send the shape of an action the person cannot use: no refund
 * figures without the refund permission, no "verify" without the order one. The routes check the permissions again.
 */
export function shapeSummaryFor<
  T extends { can_verify_manual: boolean; refund: unknown },
>(summary: T, access: PaymentAccess) {
  return {
    ...summary,
    can_verify_manual: summary.can_verify_manual && access.manage_order,
    refund: access.refund ? summary.refund : null,
    access,
  };
}
