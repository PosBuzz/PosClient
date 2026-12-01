import {
  AttemptView,
  GatewayContext,
  GatewayError,
  PaymentGatewayAdapter,
  PayStatus,
  poisha,
  twoDecimals,
  VerifyResult,
  text,
} from '../gateway-adapter';
import { redact } from '../redact';

const str = text;

/** bKash's own wording for a refused customer or a refused app, reduced to plain sentences for the shop and the customer */
const WRONG_APP = 'Wrong username, password, app key or app secret.';
const ALREADY_DONE = new Set(['2062']);

async function requestToken(
  ctx: GatewayContext,
  kind: 'grant' | 'refresh',
  refreshToken: string | null,
) {
  const c = ctx.credentials;
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/tokenized/checkout/token/${kind}`,
    headers: { username: c.username ?? '', password: c.password ?? '' },
    json: {
      app_key: c.app_key ?? '',
      app_secret: c.app_secret ?? '',
      ...(kind === 'refresh' ? { refresh_token: refreshToken ?? '' } : {}),
    },
  });
  const body = response.body;
  if (response.status === 429 || str(body.statusCode) === '9990') {
    throw new GatewayError(
      'bKash is limiting token requests for this account. Please try again in an hour.',
      true,
    );
  }
  if (str(body.statusCode) !== '0000' || !str(body.id_token)) {
    throw new GatewayError(WRONG_APP);
  }
  return {
    token: str(body.id_token),
    refresh: str(body.refresh_token) || null,
    expiresInSeconds: Number(body.expires_in) || 3600,
  };
}

async function call(
  ctx: GatewayContext,
  path: string,
  json: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = await ctx.tokens.token((kind, refresh) =>
    requestToken(ctx, kind, refresh),
  );
  const send = (idToken: string) =>
    ctx.http.request({
      method: 'POST',
      url: `${ctx.baseUrl}/tokenized/checkout/${path}`,
      headers: {
        authorization: idToken,
        'x-app-key': ctx.credentials.app_key ?? '',
      },
      json,
    });
  let response = await send(token);
  if (response.status === 401) {
    // The token was cut short on bKash's side: forget it and use one fresh token
    await ctx.tokens.invalidate();
    const again = await ctx.tokens.token((kind, refresh) =>
      requestToken(ctx, kind, refresh),
    );
    response = await send(again);
  }
  return response.body;
}

function mapTransaction(word: string): PayStatus {
  switch (word) {
    case 'Completed':
      return 'PAID';
    case 'Cancelled':
      return 'CANCELLED';
    case 'Failed':
    case 'Expired':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

function result(
  body: Record<string, unknown>,
  attempt: AttemptView,
  paymentId: string,
): VerifyResult {
  const status = mapTransaction(str(body.transactionStatus));
  const paid = status === 'PAID' && str(body.statusCode || '0000') === '0000';
  return {
    status: paid ? 'PAID' : status === 'PAID' ? 'FAILED' : status,
    amount: paid ? twoDecimals(str(body.amount) || '0') : undefined,
    gatewayTxnId: str(body.trxID) || undefined,
    gatewayRef: paymentId,
    // Our invoice number is the attempt id: a payment that names another is not this order's
    matchesOrder: str(body.merchantInvoiceNumber) === attempt.id,
    raw: redact(body) as Record<string, unknown>,
  };
}

/**
 * bKash Tokenized Checkout (PLAN 13.3): grant token, create, redirect, then **execute** (mandatory). Tokens come from the
 * shop's cached token (two grant or refresh calls an hour are all bKash allows per app). The browser's `status` is a hint:
 * the execute and query answers decide, and the invoice number in them must be our attempt.
 */
export const bkashAdapter: PaymentGatewayAdapter = {
  id: 'bkash',
  prismaId: 'BKASH',
  label: 'bKash',
  requiredFields: [
    {
      name: 'username',
      label: 'Username',
      kind: 'text',
      help: 'The username in the bKash merchant credentials email.',
    },
    { name: 'password', label: 'Password', kind: 'secret' },
    { name: 'app_key', label: 'App key', kind: 'text' },
    { name: 'app_secret', label: 'App secret', kind: 'secret' },
  ],
  // bKash can send payment notices to a URL that bKash support sets up; nothing here depends on it
  webhookSetup: 'ask-support',

  async testCredentials(ctx) {
    try {
      await ctx.tokens.token((kind, refresh) =>
        requestToken(ctx, kind, refresh),
      );
      return { ok: true, message: 'Connected to bKash.' };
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
        'bKash cannot take this amount. Please choose another payment method.',
      );
    }
    const body = await call(ctx, 'create', {
      mode: '0011',
      payerReference: input.customer.phone,
      callbackURL: input.returnUrl,
      amount: input.amount,
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: input.attemptId,
    });
    if (
      str(body.statusCode) !== '0000' ||
      !str(body.bkashURL) ||
      !str(body.paymentID)
    ) {
      throw new GatewayError('bKash did not accept the request.');
    }
    return { redirectUrl: str(body.bkashURL), gatewayRef: str(body.paymentID) };
  },

  handleCallback(params) {
    const word = str(params.status).toLowerCase();
    return {
      gatewayRef: str(params.paymentID) || undefined,
      hint:
        word === 'success'
          ? 'PAID'
          : word === 'cancel'
            ? 'CANCELLED'
            : word === 'failure'
              ? 'FAILED'
              : 'PENDING',
    };
  },

  async verify(ctx, attempt, hint): Promise<VerifyResult> {
    // The payment id is the one we stored when we created the payment; the browser's copy is never used
    const paymentId = attempt.gatewayRef;
    if (!paymentId) {
      return {
        status: 'FAILED',
        matchesOrder: true,
        message: 'No payment was started.',
        raw: {},
      };
    }
    if (hint?.gatewayRef && hint.gatewayRef !== paymentId) {
      return { status: 'PENDING', matchesOrder: false, raw: {} };
    }

    const query = async () =>
      call(ctx, 'payment/status', { paymentID: paymentId });

    if (hint?.status === 'PAID') {
      const executed = await call(ctx, 'execute', { paymentID: paymentId });
      const code = str(executed.statusCode);
      if (code === '0000' || ALREADY_DONE.has(code)) {
        // An answer that is not a completed payment (already executed before) is asked again by query
        const body = code === '0000' ? executed : await query();
        return result(body, attempt, paymentId);
      }
      return {
        status: 'FAILED',
        matchesOrder: true,
        message: 'bKash did not complete the payment.',
        gatewayRef: paymentId,
        raw: redact(executed) as Record<string, unknown>,
      };
    }

    const status = await query();
    if (str(status.transactionStatus) === 'Authorized') {
      // The customer confirmed but the browser never came back: finish the payment from here
      const executed = await call(ctx, 'execute', { paymentID: paymentId });
      if (str(executed.statusCode) === '0000') {
        return result(executed, attempt, paymentId);
      }
      const again = await query();
      return result(again, attempt, paymentId);
    }
    return result(status, attempt, paymentId);
  },

  async refund(ctx, input) {
    const body = await call(ctx, 'payment/refund', {
      paymentID: input.attempt.gatewayRef,
      amount: input.amount,
      trxID: input.attempt.gatewayTxnId,
      sku: 'order',
      reason: input.reason.slice(0, 100),
    });
    if (
      str(body.statusCode) === '0000' &&
      str(body.transactionStatus) === 'Completed'
    ) {
      return { ok: true, refundId: str(body.refundTrxId) || undefined };
    }
    return {
      ok: false,
      message:
        'bKash refused the refund. Refund it in the bKash merchant panel.',
    };
  },
};
