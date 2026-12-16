import { createHmac } from 'node:crypto';
import {
  AttemptView,
  GatewayContext,
  GatewayError,
  PayStatus,
  PaymentGatewayAdapter,
  poisha,
  text,
  twoDecimals,
  VerifyResult,
} from '../gateway-adapter';
import { redactAnswer } from '../redact';
import { checkoutUrl } from './common';

const str = text;

const WRONG_LOGIN = 'Wrong username, password or hash key.';
/** The token lives about six hours in the sandbox; a short life here costs one extra call and nothing else */
const TOKEN_SECONDS = 1800;
const PLACEHOLDER = { state: 'Dhaka', postcode: '1200', country: 'BD' };

/** EPS signs each call: `x-hash` is base64(HMAC-SHA512(hash key as plain text, the value the call is about)) */
const hashOf = (ctx: GatewayContext, value: string) =>
  createHmac('sha512', ctx.credentials.hash_key ?? '')
    .update(value, 'utf8')
    .digest('base64');

async function requestToken(ctx: GatewayContext) {
  const userName = ctx.credentials.username ?? '';
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/v1/Auth/GetToken`,
    headers: { 'x-hash': hashOf(ctx, userName) },
    json: { userName, password: ctx.credentials.password ?? '' },
  });
  // Errors come back as 200 with the token empty
  if (!str(response.body.token)) throw new GatewayError(WRONG_LOGIN);
  return {
    token: str(response.body.token),
    refresh: null,
    expiresInSeconds: TOKEN_SECONDS,
  };
}

/** A call with the shop's cached token; a 401 means EPS ended it early, so one fresh token is used once */
async function call(
  ctx: GatewayContext,
  input: {
    method: 'GET' | 'POST';
    path: string;
    signed: string;
    json?: unknown;
    query?: Record<string, string>;
  },
) {
  const send = (token: string) =>
    ctx.http.request({
      method: input.method,
      url: `${ctx.baseUrl}${input.path}`,
      headers: {
        'x-hash': hashOf(ctx, input.signed),
        authorization: `Bearer ${token}`,
      },
      json: input.json,
      query: input.query,
    });
  const get = () => ctx.tokens.token(() => requestToken(ctx));
  let response = await send(await get());
  // Observed on the sandbox: a bad token is a 302 redirect with an empty body, not a 401
  if ([401, 403, 302].includes(response.status)) {
    await ctx.tokens.invalidate();
    response = await send(await get());
  }
  return response.body;
}

/** EPS's `Status` word. An unpaid transaction also reads "Cancel", so that word is settled in `verify`, with the browser's hint */
function statusOf(word: string): PayStatus {
  switch (word.trim().toLowerCase()) {
    case 'success':
    case 'successful':
      return 'PAID';
    case 'cancel':
    case 'cancelled':
    case 'canceled':
      return 'CANCELLED';
    case 'failed':
    case 'fail':
    case 'error':
    case 'declined':
    case 'rejected':
    case 'expired':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

/**
 * EPS, Easy Payment System (PLAN 13.3; the docs are not public, so this follows the official PHP sample and the sandbox's
 * own answers, see D-099): HMAC-signed token, initialise, redirect, then the transaction status API by our attempt id as
 * `merchantTransactionId`. The IPN is encrypted with a key whose derivation is not documented, so nothing uses it: the
 * customer's return and the reconcile job confirm payments. No refund call: EPS publishes none.
 */
export const epsAdapter: PaymentGatewayAdapter = {
  id: 'eps',
  prismaId: 'EPS',
  label: 'EPS',
  requiredFields: [
    { name: 'merchant_id', label: 'Merchant ID', kind: 'text' },
    { name: 'store_id', label: 'Store ID', kind: 'text' },
    { name: 'username', label: 'Username', kind: 'text' },
    { name: 'password', label: 'Password', kind: 'secret' },
    {
      name: 'hash_key',
      label: 'Hash key',
      kind: 'secret',
      help: 'The hash key EPS gave your merchant account.',
    },
  ],
  webhookSetup: 'none',

  async testCredentials(ctx) {
    try {
      await ctx.tokens.token(() => requestToken(ctx));
      return { ok: true, message: 'Connected to EPS.' };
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
        'EPS cannot take this amount. Please choose another payment method.',
      );
    }
    const body = await call(ctx, {
      method: 'POST',
      path: '/v1/EPSEngine/InitializeEPS',
      signed: input.attemptId,
      json: {
        merchantId: ctx.credentials.merchant_id ?? '',
        storeId: ctx.credentials.store_id ?? '',
        // EPS refuses a second payment with the same `CustomerOrderId` ("Customer OrderId exist"), so a retry of an order needs a new one
        CustomerOrderId: input.attemptId,
        merchantTransactionId: input.attemptId,
        transactionTypeId: 1,
        totalAmount: Number(input.amount),
        successUrl: input.returnUrl,
        failUrl: input.returnUrl,
        cancelUrl: input.returnUrl,
        customerName: input.customer.name,
        customerEmail: input.customer.email ?? 'noreply@posbuzz.xyz',
        customerAddress: input.customer.address,
        customerCity: input.customer.district || 'Dhaka',
        customerState: PLACEHOLDER.state,
        customerPostcode: PLACEHOLDER.postcode,
        customerCountry: PLACEHOLDER.country,
        customerPhone: input.customer.phone,
        productName: `Order ${input.orderNumber}`,
      },
    });
    if (!str(body.RedirectURL) || !str(body.TransactionId)) {
      throw new GatewayError('EPS did not accept the request.');
    }
    return {
      redirectUrl: checkoutUrl(str(body.RedirectURL)),
      gatewayRef: str(body.TransactionId),
    };
  },

  handleCallback(params) {
    // EPS's return has stray spaces in its names and values ("EPSTransactionId%20=%2042633371312015%20&%20ErrorCode=")
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      clean[key.trim()] = str(value).trim();
    }
    return {
      tranId: clean.MerchantTransactionId || undefined,
      gatewayRef: clean.EPSTransactionId || undefined,
      hint: statusOf(clean.Status ?? ''),
    };
  },

  async verify(ctx, attempt: AttemptView, hint): Promise<VerifyResult> {
    const body = await call(ctx, {
      method: 'GET',
      path: '/v1/EPSEngine/CheckMerchantTransactionStatus',
      signed: attempt.id,
      query: { merchantTransactionId: attempt.id },
    });
    const raw = redactAnswer(body) as Record<string, unknown>;
    if (!str(body.MerchantTransactionId) && !str(body.Status)) {
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    let status = statusOf(str(body.Status));
    // "Cancel" is also what a payment that nobody has finished reads: it is a cancel only when the customer came back saying so
    if (
      status === 'CANCELLED' &&
      hint?.status !== 'CANCELLED' &&
      hint?.status !== 'FAILED'
    ) {
      status = 'PENDING';
    }
    return {
      status,
      amount:
        status === 'PAID'
          ? twoDecimals(str(body.TotalAmount) || '0')
          : undefined,
      gatewayTxnId: str(body.EPSTransactionId) || undefined,
      gatewayRef: str(body.EPSTransactionId) || attempt.gatewayRef || undefined,
      matchesOrder: str(body.MerchantTransactionId) === attempt.id,
      raw,
    };
  },
};
