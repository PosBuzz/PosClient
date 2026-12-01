import {
  AttemptView,
  GatewayContext,
  GatewayError,
  InitiateInput,
  PayStatus,
  PaymentGatewayAdapter,
  poisha,
  RefundInput,
  twoDecimals,
  VerifyResult,
  text,
} from '../gateway-adapter';
import { redact } from '../redact';

const str = text;

const MIN_POISHA = 1000; // 10 BDT
const MAX_POISHA = 50_000_000; // 500,000 BDT

function auth(ctx: GatewayContext) {
  return {
    store_id: ctx.credentials.store_id ?? '',
    store_passwd: ctx.credentials.store_passwd ?? '',
  };
}

/** What a failed session start means to the shop, without handing on the gateway's text */
function sessionFailure(reason: string): string {
  return /credential|de-?active|invalid store|store id|password/i.test(reason)
    ? 'Wrong store ID or password.'
    : 'SSLCommerz did not accept the request.';
}

/** Maps the `status` word SSLCommerz uses in its browser return, IPN and validation answers */
function statusOf(word: string): PayStatus {
  switch (word.toUpperCase()) {
    case 'VALID':
    case 'VALIDATED':
      return 'PAID';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'FAILED':
    case 'EXPIRED':
    case 'UNATTEMPTED':
    case 'INVALID_TRANSACTION':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

/**
 * SSLCommerz (PLAN 13.3): redirect to the hosted page; the success, fail and cancel URLs and the IPN URL are sent with
 * each session, so there is nothing for the shop to paste into a panel. Whatever the browser or the IPN carries is a hint;
 * the validation API, asked with our store credentials, decides.
 */
export const sslcommerzAdapter: PaymentGatewayAdapter = {
  id: 'sslcommerz',
  prismaId: 'SSLCOMMERZ',
  label: 'SSLCommerz',
  requiredFields: [
    {
      name: 'store_id',
      label: 'Store ID',
      kind: 'text',
      help: 'From your SSLCommerz merchant panel.',
    },
    {
      name: 'store_passwd',
      label: 'Store password',
      kind: 'secret',
      help: 'The store password (API password), not your panel login.',
    },
  ],
  webhookSetup: 'per-request',

  async testCredentials(ctx) {
    // SSLCommerz has no "check my keys" call: starting a ten-taka session is what it accepts for that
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
      return { ok: true, message: 'Connected to SSLCommerz.' };
    } catch (error) {
      if (error instanceof GatewayError) {
        return { ok: false, message: error.message };
      }
      throw error;
    }
  },

  async initiatePayment(ctx, input) {
    const cents = poisha(input.amount);
    if (cents === null || cents < MIN_POISHA || cents > MAX_POISHA) {
      throw new GatewayError(
        'SSLCommerz takes orders from ৳10 to ৳500,000. Please choose another payment method.',
      );
    }
    const session = await startSession(ctx, input);
    return { redirectUrl: session.url, gatewayRef: session.key };
  },

  handleCallback(params) {
    return {
      tranId: str(params.tran_id) || undefined,
      gatewayRef: str(params.val_id) || undefined,
      hint: statusOf(str(params.status)),
    };
  },

  async verify(ctx, attempt: AttemptView, hint): Promise<VerifyResult> {
    const valId = hint?.gatewayRef || '';
    if (!valId) return lookupByTran(ctx, attempt);
    const checked = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/validator/api/validationserverAPI.php`,
      query: { ...auth(ctx), val_id: valId, format: 'json' },
    });
    const body = checked.body;
    assertCredentials(body);
    // The val_id came from a browser or an IPN and is not trusted: one SSLCommerz does not know says nothing about the
    // payment (a forged return must not fail the real one), so ask by our own transaction id
    if (str(body.status).toUpperCase() === 'INVALID_TRANSACTION') {
      return lookupByTran(ctx, attempt);
    }
    return fromValidation(body, valId, attempt);
  },

  async refund(ctx, input: RefundInput) {
    const bank = input.attempt.gatewayTxnId;
    if (!bank) {
      return {
        ok: false,
        message: 'This payment has no bank transaction to refund.',
      };
    }
    const response = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/validator/api/merchantTransIDvalidationAPI.php`,
      query: {
        ...auth(ctx),
        bank_tran_id: bank,
        refund_amount: input.amount,
        refund_remarks: input.reason.slice(0, 100),
        refe_id: input.refundKey.slice(0, 30),
        v: '1',
        format: 'json',
      },
    });
    const body = response.body;
    assertCredentials(body);
    if (str(body.APIConnect).toUpperCase() !== 'DONE') {
      return {
        ok: false,
        message: 'SSLCommerz did not accept the refund request.',
      };
    }
    const refundId = str(body.refund_ref_id) || undefined;
    const said = `${str(body.errorReason)} ${str(body.status)} ${str(body.message)}`;
    // A refund asked for while another is under way is answered 'Already refund initiated!' with the EARLIER refund's
    // reference (a few minutes later the sandbox takes a new one): it is not a new refund
    if (
      /already\s+refund/i.test(said) ||
      (refundId && input.earlierRefundIds?.includes(refundId))
    ) {
      return {
        ok: false,
        message:
          'SSLCommerz already has a refund under way for this payment, so no new one was started. Try again in a few minutes, or refund it in the SSLCommerz panel.',
      };
    }
    const state = str(body.status).toLowerCase();
    // `success` only means the refund was started: SSLCommerz then shows it as `processing` until the bank has paid it back
    if (state === 'success' || state === 'processing') {
      return { ok: true, pending: true, refundId };
    }
    return {
      ok: false,
      message:
        'SSLCommerz refused the refund. Refund it in the SSLCommerz panel.',
    };
  },

  async refundStatus(ctx, input) {
    // SSLCommerz is asked by its own refund reference; without one there is nothing to ask
    if (!input.refundId) return { state: 'PENDING' };
    const response = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/validator/api/merchantTransIDvalidationAPI.php`,
      query: { ...auth(ctx), refund_ref_id: input.refundId, format: 'json' },
    });
    const body = response.body;
    assertCredentials(body);
    const state = str(body.status).toLowerCase();
    const refundedOn = str(body.refunded_on);
    const dated = refundedOn !== '' && !/^0000-00-00/.test(refundedOn);
    if ((state === 'refunded' || state === 'success') && dated) {
      return { state: 'DONE' };
    }
    if (state === 'failed' || state === 'cancelled' || state === 'rejected') {
      return {
        state: 'FAILED',
        message:
          'SSLCommerz did not complete the refund. Refund it in the SSLCommerz panel.',
      };
    }
    return { state: 'PENDING' };
  },
};

async function startSession(
  ctx: GatewayContext,
  input: InitiateInput,
): Promise<{ url: string; key: string }> {
  const city = input.customer.district || 'Dhaka';
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/gwprocess/v4/api.php`,
    form: {
      ...auth(ctx),
      total_amount: input.amount,
      currency: 'BDT',
      tran_id: input.attemptId,
      success_url: input.returnUrl,
      fail_url: input.returnUrl,
      cancel_url: input.returnUrl,
      ipn_url: input.ipnUrl,
      cus_name: input.customer.name,
      cus_email: input.customer.email ?? 'noreply@posbuzz.xyz',
      cus_add1: input.customer.address,
      cus_city: city,
      cus_country: 'Bangladesh',
      cus_phone: input.customer.phone,
      shipping_method: 'NO',
      product_name: `Order ${input.orderNumber}`,
      product_category: 'General',
      product_profile: 'general',
    },
  });
  const body = response.body;
  if (
    str(body.status).toUpperCase() !== 'SUCCESS' ||
    !str(body.GatewayPageURL)
  ) {
    throw new GatewayError(sessionFailure(str(body.failedreason)));
  }
  return { url: str(body.GatewayPageURL), key: str(body.sessionkey) };
}

const CREDENTIAL_PROBLEM =
  "SSLCommerz does not accept the shop's store ID or password. The shop must correct them in the payment settings.";

/**
 * SSLCommerz answers wrong store credentials with APIConnect other than DONE (FAILED, INVALID_CREDENTIAL ...) and, on a
 * lookup, no_of_trans_found 0. That is a setup problem, never "payment still pending".
 */
function assertCredentials(body: Record<string, unknown>) {
  const connect = str(body.APIConnect).toUpperCase();
  if (connect && connect !== 'DONE') {
    throw new GatewayError(CREDENTIAL_PROBLEM);
  }
}

/** The validation answer as a result: currency and risk are read here, the amount is compared by the pipeline */
function fromValidation(
  body: Record<string, unknown>,
  valId: string,
  attempt: AttemptView,
): VerifyResult {
  const status = statusOf(str(body.status));
  const paid = status === 'PAID';
  const currency = str(body.currency_type) || str(body.currency);
  // Only BDT is taken: an amount in another currency is not comparable with the order total
  const wrongCurrency = paid && currency !== '' && currency !== 'BDT';
  const risky = paid && str(body.risk_level) === '1';
  return {
    status,
    amount:
      paid && !wrongCurrency ? twoDecimals(str(body.amount) || '0') : undefined,
    gatewayTxnId: str(body.bank_tran_id) || undefined,
    gatewayRef: valId,
    // The transaction the gateway names must be our attempt
    matchesOrder: str(body.tran_id) === attempt.id,
    riskNote: risky
      ? `SSLCommerz marked this payment as not safe (${str(body.risk_title) || 'risk level 1'}). Check it before you ship.`
      : undefined,
    raw: redact(body) as Record<string, unknown>,
  };
}

/** No usable val_id (closed browser, or one SSLCommerz does not know): ask by our own transaction id */
async function lookupByTran(
  ctx: GatewayContext,
  attempt: AttemptView,
): Promise<VerifyResult> {
  const found = await ctx.http.request({
    method: 'GET',
    url: `${ctx.baseUrl}/validator/api/merchantTransIDvalidationAPI.php`,
    query: { ...auth(ctx), tran_id: attempt.id, format: 'json' },
  });
  assertCredentials(found.body);
  const elements = Array.isArray(found.body.element)
    ? (found.body.element as Record<string, unknown>[])
    : [];
  const pending = (): VerifyResult => ({
    status: 'PENDING',
    matchesOrder: true,
    raw: redact(found.body) as Record<string, unknown>,
  });
  const settled = elements.find((e) => statusOf(str(e.status)) === 'PAID');
  if (!settled) {
    // Real answers: an abandoned session is PROCESSING, a tran_id SSLCommerz never saw is INVALID: both are "not yet"
    const newest = elements[elements.length - 1];
    const status = newest ? statusOf(str(newest.status)) : 'PENDING';
    return status === 'PENDING'
      ? pending()
      : {
          status,
          matchesOrder: true,
          raw: redact(found.body) as Record<string, unknown>,
        };
  }
  const valId = str(settled.val_id);
  if (!valId) return pending();
  const checked = await ctx.http.request({
    method: 'GET',
    url: `${ctx.baseUrl}/validator/api/validationserverAPI.php`,
    query: { ...auth(ctx), val_id: valId, format: 'json' },
  });
  assertCredentials(checked.body);
  if (str(checked.body.status).toUpperCase() === 'INVALID_TRANSACTION') {
    return pending();
  }
  return fromValidation(checked.body, valId, attempt);
}
