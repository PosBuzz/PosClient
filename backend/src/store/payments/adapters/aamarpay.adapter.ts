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

function auth(ctx: GatewayContext) {
  return {
    store_id: ctx.credentials.store_id ?? '',
    signature_key: ctx.credentials.signature_key ?? '',
  };
}

/** Plain words for a refused session start; the gateway's own text is never passed on */
function startFailure(body: Record<string, unknown>): string {
  return /store|signature|key|auth|credential|merchant/i.test(reasonText(body))
    ? 'Wrong store ID or signature key.'
    : 'aamarPay did not accept the request.';
}

/** aamarPay's `pay_status` word as the browser return, the IPN and the transaction check carry it */
function statusOf(word: string): PayStatus {
  switch (word.trim().toLowerCase()) {
    case 'successful':
    case 'success':
      return 'PAID';
    case 'cancelled':
    case 'canceled':
      return 'CANCELLED';
    case 'failed':
    case 'fail':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

/** The bank's reference: the check API calls it `bank_trxid`, the browser return `bank_txn`; unpaid reads "Not-Available" */
function bankReference(body: Record<string, unknown>): string {
  const value = str(body.bank_trxid) || str(body.bank_txn);
  return value && value !== 'Not-Available' ? value : '';
}

const CANCEL_PARAM = 'aamarpay_result';

function withCancelMarker(returnUrl: string): string {
  try {
    const url = new URL(returnUrl);
    url.searchParams.set(CANCEL_PARAM, 'cancel');
    return url.toString();
  } catch {
    return returnUrl;
  }
}

async function startSession(ctx: GatewayContext, input: InitiateInput) {
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/jsonpost.php`,
    json: {
      ...auth(ctx),
      tran_id: input.attemptId,
      amount: input.amount,
      currency: 'BDT',
      desc: `Order ${input.orderNumber}`,
      cus_name: input.customer.name,
      cus_email: input.customer.email ?? 'noreply@posbuzz.xyz',
      cus_phone: input.customer.phone,
      cus_add1: input.customer.address,
      cus_city: input.customer.district || 'Dhaka',
      cus_country: 'Bangladesh',
      // aamarPay posts back to these; each carries `pay_status`, and nothing in it is believed
      success_url: input.returnUrl,
      fail_url: input.returnUrl,
      // A cancel is a bare GET with no fields, and aamarPay's check API never records it (it still reads "Not-Available"),
      // so the cancel address carries its own marker
      cancel_url: withCancelMarker(input.returnUrl),
      type: 'json',
    },
  });
  const body = response.body;
  const payment = str(body.payment_url);
  if (!payment || str(body.result).toLowerCase() === 'false') {
    throw new GatewayError(startFailure(body));
  }
  const url = checkoutUrl(payment);
  return {
    url,
    key: new URL(url).searchParams.get('track') || input.attemptId,
  };
}

/**
 * aamarPay (PLAN 13.3): redirect to the hosted page; success, fail and cancel come back to the shop as a POST that is not
 * signed, so the transaction search API (our attempt id as `request_id`, our store credentials) decides. The IPN is set up
 * on aamarPay's side by their support (`ask-support`); nothing waits for it, the reconcile job asks too.
 * No refund call: aamarPay's refund API is not in its public documentation, so refunds are made in its panel.
 */
export const aamarpayAdapter: PaymentGatewayAdapter = {
  id: 'aamarpay',
  prismaId: 'AAMARPAY',
  label: 'aamarPay',
  requiredFields: [
    {
      name: 'store_id',
      label: 'Store ID',
      kind: 'text',
      help: 'From your aamarPay merchant panel.',
    },
    {
      name: 'signature_key',
      label: 'Signature key',
      kind: 'secret',
      help: 'The signature key of the store, not your panel password.',
    },
  ],
  webhookSetup: 'ask-support',

  async testCredentials(ctx) {
    // No "check my keys" call exists: opening a ten-taka session charges nothing and tells a wrong key from a right one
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
      return { ok: true, message: 'Connected to aamarPay.' };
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
        'aamarPay cannot take this amount. Please choose another payment method.',
      );
    }
    const session = await startSession(ctx, input);
    return { redirectUrl: session.url, gatewayRef: session.key };
  },

  handleCallback(params) {
    return {
      tranId: str(params.mer_txnid) || undefined,
      gatewayRef: str(params.pg_txnid) || undefined,
      hint:
        str(params[CANCEL_PARAM]) === 'cancel'
          ? 'CANCELLED'
          : statusOf(str(params.pay_status)),
    };
  },

  async verify(ctx, attempt: AttemptView, hint): Promise<VerifyResult> {
    // Always asked by our own transaction id: the browser's and the IPN's copy of anything is never used
    const checked = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/api/v1/trxcheck/request.php`,
      query: { request_id: attempt.id, ...auth(ctx), type: 'json' },
    });
    const body = checked.body;
    const raw = redactAnswer(body) as Record<string, unknown>;
    if (!str(body.mer_txnid)) {
      // Unknown to aamarPay (the customer has not reached its page yet), or an answer without a transaction
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    let status = statusOf(str(body.pay_status));
    // Unpaid reads "Not-Available" whether the customer cancelled or is still on the page: the cancel is only the
    // browser's word, and after it the same page can still be paid (seen on the sandbox), so it is provisional
    const provisional = status === 'PENDING' && hint?.status === 'CANCELLED';
    if (provisional) status = 'CANCELLED';
    // "Successful" counts only with aamarPay's own success code (2) when it sends one
    if (
      status === 'PAID' &&
      str(body.status_code) &&
      str(body.status_code) !== '2'
    ) {
      status = 'PENDING';
    }
    const currency = str(body.currency);
    // `amount_original` is what the shop asked for; `amount` can include the gateway's charge when the buyer carries it
    const reported = str(body.amount_original) || str(body.amount);
    const goodCurrency = !currency || currency.toUpperCase() === 'BDT';
    return {
      status,
      amount:
        status === 'PAID' && goodCurrency
          ? twoDecimals(reported || '0')
          : undefined,
      gatewayTxnId: bankReference(body) || str(body.pg_txnid) || undefined,
      gatewayRef: str(body.pg_txnid) || attempt.gatewayRef || undefined,
      matchesOrder: str(body.mer_txnid) === attempt.id,
      raw,
      ...(provisional ? { provisional } : {}),
    };
  },
};
