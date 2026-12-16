import {
  decideInvoice,
  DEFAULT_INVOICE_SETTINGS,
  InvoiceFacts,
} from './invoice-rules';

const facts = (
  over: Partial<InvoiceFacts> = {},
  settings = {},
): InvoiceFacts => ({
  settings: { ...DEFAULT_INVOICE_SETTINGS, ...settings },
  branchId: 1,
  hasCustomer: true,
  hasPhone: true,
  hasEmail: true,
  hasBalance: true,
  smsFeature: true,
  emailFeature: true,
  ...over,
});

describe('decideInvoice (PLAN 24 and 27.4 Q11)', () => {
  it('[BE-INV-020] default rule: on for a sale with a phone while the shop has credit', () => {
    expect(decideInvoice(facts())).toEqual({
      sms: true,
      email: false,
      skip: null,
    });
  });

  it('[BE-INV-021] default rule: off when the shop has no credit; an explicit "on" still tries (the log then says no balance)', () => {
    expect(decideInvoice(facts({ hasBalance: false })).skip).toBe(
      'no_balance_default_off',
    );
    expect(
      decideInvoice(facts({ hasBalance: false }, { enabled: true })).sms,
    ).toBe(true);
  });

  it('[BE-INV-027] without credit the default rule still sends mail, never SMS', () => {
    expect(
      decideInvoice(facts({ hasBalance: false }, { channel: 'EMAIL' })),
    ).toEqual({ sms: false, email: true, skip: null });
    expect(
      decideInvoice(facts({ hasBalance: false }, { channel: 'BOTH' })),
    ).toEqual({ sms: false, email: true, skip: null });
    expect(
      decideInvoice(
        facts({ hasBalance: false, hasEmail: false }, { channel: 'BOTH' }),
      ).skip,
    ).toBe('nothing_to_send_to');
  });

  it('[BE-INV-022] the shop can turn it off', () => {
    expect(decideInvoice(facts({}, { enabled: false })).skip).toBe('disabled');
  });

  it('[BE-INV-023] a branch can be switched off on its own', () => {
    const settings = { disabledBranchIds: [1] };
    expect(decideInvoice(facts({}, settings)).skip).toBe('branch_off');
    expect(decideInvoice(facts({ branchId: 2 }, settings)).sms).toBe(true);
  });

  it('[BE-INV-024] walk-in sales are skipped only when the shop excludes them', () => {
    expect(decideInvoice(facts({ hasCustomer: false })).sms).toBe(true);
    expect(
      decideInvoice(facts({ hasCustomer: false }, { excludeWalkIn: true }))
        .skip,
    ).toBe('walk_in');
  });

  it('[BE-INV-025] channels: SMS needs a phone, email needs an address, both sends what it can', () => {
    expect(decideInvoice(facts({ hasPhone: false })).skip).toBe(
      'nothing_to_send_to',
    );
    expect(decideInvoice(facts({}, { channel: 'EMAIL' }))).toEqual({
      sms: false,
      email: true,
      skip: null,
    });
    expect(decideInvoice(facts({}, { channel: 'BOTH' }))).toEqual({
      sms: true,
      email: true,
      skip: null,
    });
    expect(
      decideInvoice(facts({ hasEmail: false }, { channel: 'BOTH' })),
    ).toEqual({ sms: true, email: false, skip: null });
  });

  it('[BE-INV-026] a channel the plan does not include is never used', () => {
    expect(decideInvoice(facts({ smsFeature: false })).skip).toBe(
      'nothing_to_send_to',
    );
    expect(
      decideInvoice(facts({ emailFeature: false }, { channel: 'EMAIL' })).skip,
    ).toBe('nothing_to_send_to');
  });
});
