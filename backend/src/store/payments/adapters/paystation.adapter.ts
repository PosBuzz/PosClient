import {
  AttemptView,
  GatewayContext,
  GatewayError,
  InitiateInput,
  PayStatus,
  PaymentGatewayAdapter,
  poisha,
  text,
  twoDecimals,
  VerifyResult,
} from '../gateway-adapter';
import { redactAnswer } from '../redact';
import { checkoutUrl, reasonText } from './common';

const str = text;

function merchantId(ctx: GatewayContext): string {
  return ctx.credentials.merchant_id ?? '';
}

/** Plain words for a refused start; the gateway's own text is never passed on */
function startFailure(body: Record<string, unknown>): string {
  return /merchant|password|credential|token|auth|invalid|unauthori[sz]ed/i.test(
    reasonText(body),
  )
    ? 'Wrong merchant ID or password.'
    : 'PayStation did not accept the request.';
}

/** The word PayStation puts in `status` on the browser return and in `trx_status` on the notice and the status check */
function statusOf(word: string): PayStatus {
  switch (word.trim().toLowerCase()) {
    case 'success':
    case 'successful':
      return 'PAID';
    case 'cancel':
    case 'canceled':
    case 'cancelled':
      return 'CANCELLED';
    case 'failed':
    case 'fail':
      return 'FAILED';
    default:
      // processing (observed), refund and any word we do not know leave the payment open
      return 'PENDING';
  }
}

/** `payment_amount` is documented as an integer: a whole total goes as "1380", anything else keeps its poisha */
function amountField(amount: string): string {
  const cents = poisha(amount);
  if (cents === null) return amount;
  return cents % 100 === 0 ? String(cents / 100) : twoDecimals(cents / 100);
}

async function startSession(ctx: GatewayContext, input: InitiateInput) {
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/initiate-payment`,
    form: {
      merchantId: merchantId(ctx),
      password: ctx.credentials.password ?? '',
      // Our attempt id: PayStation refuses a repeated invoice number (1008), so a retry of an order is a new attempt
      invoice_number: input.attemptId,
      currency: 'BDT',
      payment_amount: amountField(input.amount),
      // 0: the shop carries PayStation's charge, so the customer pays exactly the order total
      pay_with_charge: '0',
      reference: `Order ${input.orderNumber}`,
      cust_name: input.customer.name,
      cust_phone: input.customer.phone,
      cust_email: input.customer.email ?? 'noreply@posbuzz.xyz',
      cust_address: input.customer.address,
      // The browser comes back here with `status`, `invoice_number` and `trx_id` added; nothing in it is believed
      callback_url: input.returnUrl,
    },
  });
  const body = response.body;
  const payment = str(body.payment_url);
  if (str(body.status).toLowerCase() !== 'success' || !payment) {
    throw new GatewayError(startFailure(body));
  }
  return checkoutUrl(payment);
}

/**
 * PayStation (paystation.com.bd; PLAN 13.3, D-103): hosted checkout, the customer comes back to the shop with `status`,
 * `invoice_number` and `trx_id` in the address, which is unsigned, so the status API (our attempt id as `invoice_number`,
 * the merchant id in a header) decides. Its notice (IPN) is one address per merchant that PayStation support is given
 * (`ask-support`), sent for successful payments only and unsigned; nothing waits for it, the reconcile job asks too.
 * No refund call: PayStation documents none, so refunds are made in its merchant panel.
 * Built from PayStation's official documentation and its official WooCommerce plugin, then checked by hand against the real sandbox
 * (D-103): `trx_status` reads processing / successful / cancelled (lower case), the return says `status=Successful` or `Canceled`.
 * Not seen on the sandbox: a failed payment's words, the IPN, live behaviour.
 */
export const paystationAdapter: PaymentGatewayAdapter = {
  id: 'paystation',
  prismaId: 'PAYSTATION',
  label: 'PayStation',
  requiredFields: [
    {
      name: 'merchant_id',
      label: 'Merchant ID',
      kind: 'text',
      help: 'The merchant ID PayStation gave you, like 104-1234567890.',
    },
    {
      name: 'password',
      label: 'Password',
      kind: 'secret',
      help: 'The API password PayStation gave you for this merchant ID, not your merchant panel login.',
    },
  ],
  webhookSetup: 'ask-support',

  async testCredentials(ctx) {
    // No "check my keys" call exists: opening a ten-taka checkout charges nothing and tells a wrong login from a right one
    try {
      await startSession(ctx, {
        attemptId: `TEST${Date.now().toString(36)}`.slice(0, 30),
        amount: '10.00',
        returnUrl: 'https://example.com/',
        ipnUrl: 'https://example.com/',
        customer: {
          name: 'Test',
          phone: '01700000000',
          email: null,
          address: 'Test address',
          district: null,
        },
        orderNumber: 'TEST',
      });
      return { ok: true, message: 'Connected to PayStation.' };
    } catch (error) {
      if (error instanceof GatewayError) {
        return { ok: false, message: error.message };
      }
      throw error;
    }
  },

  async initiatePayment(ctx, input) {
    const cents = poisha(input.amount);
    if (cents === null || cents < 100) {
      throw new GatewayError(
        'PayStation cannot take this amount. Please choose another payment method.',
      );
    }
    const redirectUrl = await startSession(ctx, input);
    return { redirectUrl, gatewayRef: input.attemptId };
  },

  handleCallback(params) {
    // The return and the notice both name our attempt as `invoice_number`
    return {
      tranId: str(params.invoice_number) || undefined,
      gatewayRef: undefined,
      hint: statusOf(str(params.status) || str(params.trx_status)),
    };
  },

  async verify(ctx, attempt: AttemptView, hint): Promise<VerifyResult> {
    // Always asked by our own invoice number: the browser's and the notice's copy of anything is never used
    const checked = await ctx.http.request({
      method: 'POST',
      url: `${ctx.baseUrl}/transaction-status`,
      headers: { merchantId: merchantId(ctx) },
      form: { invoice_number: attempt.id },
    });
    const body = checked.body;
    const raw = redactAnswer(body) as Record<string, unknown>;
    const data =
      body.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : null;
    if (str(body.status_code) !== '200' || !data || !str(data.invoice_number)) {
      // 2001 "not found" (the customer has not reached the page yet), a refused call, or an answer without a transaction
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    let status = statusOf(str(data.trx_status));
    // Only the browser said cancelled and PayStation's record still reads unpaid: the same page may still be paid, so it
    // is provisional (the customer is told, the attempt stays open, a later payment is recorded)
    const provisional = status === 'PENDING' && hint?.status === 'CANCELLED';
    if (provisional) status = 'CANCELLED';
    const refunded = /^refund/i.test(str(data.trx_status).trim());
    return {
      status,
      // No currency is returned: every payment is opened in BDT
      amount:
        status === 'PAID'
          ? twoDecimals(str(data.payment_amount) || '0')
          : undefined,
      gatewayTxnId: str(data.trx_id) || undefined,
      gatewayRef: attempt.gatewayRef || attempt.id,
      matchesOrder: str(data.invoice_number) === attempt.id,
      raw,
      ...(refunded
        ? { message: 'PayStation shows this payment as refunded.' }
        : {}),
      ...(provisional ? { provisional } : {}),
    };
  },
};
