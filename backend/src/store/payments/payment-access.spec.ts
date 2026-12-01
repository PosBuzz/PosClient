import { paymentAccessOf, shapeSummaryFor } from './payment-access';

describe('payment window access', () => {
  it('[BE-PERM-003] managing the order and refunding are separate keys, and nothing is allowed without them', () => {
    expect(paymentAccessOf(['online_store.orders'])).toEqual({
      manage_order: true,
      refund: false,
    });
    expect(paymentAccessOf(['online_store.payments.refund'])).toEqual({
      manage_order: false,
      refund: true,
    });
    expect(
      paymentAccessOf(['online_store.payments', 'online_store.payments.view']),
    ).toEqual({
      manage_order: false,
      refund: false,
    });
    expect(paymentAccessOf(undefined)).toEqual({
      manage_order: false,
      refund: false,
    });
  });

  it('[BE-PERM-004] the summary hides what the person may not use: no verify button, no refund figures, and says what is allowed', () => {
    const summary = {
      can_verify_manual: true,
      refund: { amount_left: 50 },
      due: 10,
    };
    expect(
      shapeSummaryFor(summary, { manage_order: false, refund: false }),
    ).toEqual({
      can_verify_manual: false,
      refund: null,
      due: 10,
      access: { manage_order: false, refund: false },
    });
    expect(
      shapeSummaryFor(summary, { manage_order: true, refund: true }),
    ).toEqual({
      ...summary,
      access: { manage_order: true, refund: true },
    });
    // a summary that cannot be verified stays that way whatever the person may do
    expect(
      shapeSummaryFor(
        { ...summary, can_verify_manual: false },
        { manage_order: true, refund: true },
      ).can_verify_manual,
    ).toBe(false);
  });
});
