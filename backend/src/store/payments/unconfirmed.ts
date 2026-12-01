import { Prisma } from '@prisma/client';

/** What staff read on an order whose customer claimed a payment the gateway never confirmed (D-102) */
export const PAYMENT_UNCONFIRMED_FLAG =
  'Payment unconfirmed, check the gateway panel';

/**
 * Attempts that make an unpaid order "unconfirmed": the customer's return claimed success, the recheck schedule ran out and
 * the gateway never reported the money. An order that is paid by now (this way or another) is not flagged.
 */
export const UNCONFIRMED_ATTEMPT = {
  status: 'EXPIRED',
  failure_reason: null,
  return_claimed_paid_at: { not: null },
} satisfies Prisma.PaymentAttemptWhereInput;
