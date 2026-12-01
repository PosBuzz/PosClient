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
    let valId = hint?.gatewayRef || '';
    let raw: Record<string, unknown> = {};
    if (!valId) {
      // No return or IPN to read the validation id from (closed browser): ask by our own transaction id
      const found = await ctx.http.request({
        method: 'GET',
        url: `${ctx.baseUrl}/validator/api/merchantTransIDvalidationAPI.php`,
        query: { ...auth(ctx), tran_id: attempt.id, format: 'json' },
      });
      raw = found.body;
      const elements = Array.isArray(found.body.element)
        ? (found.body.element as Record<string, unknown>[])
        : [];
      const settled = elements.find((e) => statusOf(str(e.status)) === 'PAID');
      if (!settled) {
        const newest = elements[elements.length - 1];
        const status = newest ? statusOf(str(newest.status)) : 'PENDING';
        return {
          status,
          matchesOrder: true,
          raw: redact(raw) as Record<string, unknown>,
        };
      }
      valId = str(settled.val_id);
      if (!valId) {
        return {
          status: 'PENDING',
          matchesOrder: true,
          raw: redact(raw) as Record<string, unknown>,
        };
      }
    }
    const checked = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/validator/api/validationserverAPI.php`,
      query: { ...auth(ctx), val_id: valId, format: 'json' },
    });
    const body = checked.body;
    const status = statusOf(str(body.status));
    const paid = status === 'PAID';
    return {
      status,
      amount: paid ? twoDecimals(str(body.amount) || '0') : undefined,
      gatewayTxnId: str(body.bank_tran_id) || undefined,
      gatewayRef: valId,
      // The transaction the gateway names must be our attempt
      matchesOrder: str(body.tran_id) === attempt.id,
      raw: redact(body) as Record<string, unknown>,
    };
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
    if (str(body.APIConnect).toUpperCase() !== 'DONE') {
      return {
        ok: false,
        message: 'SSLCommerz did not accept the refund request.',
      };
    }
    const state = str(body.status).toLowerCase();
    if (state === 'success') {
      return { ok: true, refundId: str(body.refund_ref_id) || undefined };
    }
    if (state === 'processing') {
      return {
        ok: true,
        pending: true,
        refundId: str(body.refund_ref_id) || undefined,
      };
    }
    return {
      ok: false,
      message:
        'SSLCommerz refused the refund. Refund it in the SSLCommerz panel.',
    };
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
