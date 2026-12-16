import type { InvoiceChannel } from '@prisma/client';

/** A shop's invoice settings after the defaults are applied */
export interface EffectiveInvoiceSettings {
  /** null: the default rule, on while the shop has SMS credit (PLAN 24) */
  enabled: boolean | null;
  channel: InvoiceChannel;
  excludeWalkIn: boolean;
  disabledBranchIds: number[];
  template: string | null;
  senderId: string | null;
  sendOnReturn: boolean;
}

export const DEFAULT_INVOICE_SETTINGS: EffectiveInvoiceSettings = {
  enabled: null,
  channel: 'SMS',
  excludeWalkIn: false,
  disabledBranchIds: [],
  template: null,
  senderId: null,
  sendOnReturn: false,
};

export interface InvoiceFacts {
  settings: EffectiveInvoiceSettings;
  branchId: number;
  /** The sale has a customer record or a name; false for a walk-in */
  hasCustomer: boolean;
  hasPhone: boolean;
  hasEmail: boolean;
  /** The shop's SMS credit is above zero */
  hasBalance: boolean;
  /** The plan has SMS / email messaging */
  smsFeature: boolean;
  emailFeature: boolean;
}

export type InvoiceSkip =
  | 'disabled'
  | 'no_balance_default_off'
  | 'branch_off'
  | 'walk_in'
  | 'nothing_to_send_to';

export interface InvoiceDecision {
  sms: boolean;
  email: boolean;
  /** Why nothing is sent, when both are false */
  skip: InvoiceSkip | null;
}

/**
 * Whether an invoice goes out and over which channel (PLAN 24). Pure, so every rule has a unit test.
 * - `enabled` null is the default rule: on while the shop has credit (SMS only; mail is free). An explicit "on" with no credit still tries, and the
 *   message log then shows "Not sent: no balance" (PLAN 27.4 Q6, stop at zero).
 * - A channel is used only when the sale has the address for it and the plan has the feature.
 */
export function decideInvoice(facts: InvoiceFacts): InvoiceDecision {
  const none = (skip: InvoiceSkip): InvoiceDecision => ({
    sms: false,
    email: false,
    skip,
  });
  const { settings } = facts;
  if (settings.enabled === false) return none('disabled');
  // The default rule is about SMS credit. A mail costs the shop nothing, so it never waits for a balance.
  const creditOff = settings.enabled === null && !facts.hasBalance;
  if (creditOff && settings.channel === 'SMS') {
    return none('no_balance_default_off');
  }
  if (settings.disabledBranchIds.includes(facts.branchId)) {
    return none('branch_off');
  }
  if (settings.excludeWalkIn && !facts.hasCustomer) return none('walk_in');
  const wantsSms = settings.channel === 'SMS' || settings.channel === 'BOTH';
  const wantsEmail =
    settings.channel === 'EMAIL' || settings.channel === 'BOTH';
  const sms = wantsSms && !creditOff && facts.hasPhone && facts.smsFeature;
  const email = wantsEmail && facts.hasEmail && facts.emailFeature;
  if (!sms && !email) return none('nothing_to_send_to');
  return { sms, email, skip: null };
}
