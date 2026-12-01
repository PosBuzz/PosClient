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

/** bKash requires every API call to wait 30 s */
export const BKASH_TIMEOUT_MS = 30_000;

/** bKash's own wording for a refused customer or a refused app, reduced to plain sentences for the shop and the customer */
const WRONG_APP = 'Wrong username, password, app key or app secret.';
/** bKash says a payment is already completed: ask again instead of treating it as a failure */
const ALREADY_DONE = new Set(['2062', '2068', '2117', '2119']);

/**
 * What the customer reads for the bKash error codes a shopper can act on (payment and refund code lists, bKash developer
 * docs). Anything else gets the generic sentence: bKash's own English text is shown only for codes listed here.
 */
const CUSTOMER_MESSAGE: Record<string, string> = {
  '2006': 'bKash does not accept this amount. Please contact the shop.',
  '2010': 'The verification code was not correct. Please try again.',
  '2011': 'The PIN was not correct. Please try again.',
  '2014': 'The bKash PIN was wrong. Please try again.',
  '2015': 'Wrong PIN was entered too many times. Please try again later.',
  '2016': 'The verification code was wrong. Please try again.',
  '2017':
    'Wrong verification code was entered too many times. Please try again later.',
  '2018': 'The verification code has expired. Please start the payment again.',
  '2019': 'The PIN entry time has expired. Please start the payment again.',
  '2023': 'Your bKash balance is not enough for this payment.',
  '2029':
    'This payment was already started. Please check your order or contact the shop.',
  '2056':
    'This payment can no longer be completed. Please start the payment again.',
  '2068': 'This payment was already completed.',
  '2069': 'This payment was cancelled.',
  '2072': 'The refund amount is not valid for this payment.',
  '2077':
    'bKash does not know this transaction. Check it in the bKash merchant panel.',
  '2127': 'The payment is not completed yet, so it cannot be refunded.',
  '503': 'bKash is under maintenance. Please try again later.',
};
const GENERIC_FAILED = 'bKash did not complete the payment.';

/** bKash code of an error answer: V1 `statusCode`, Tokenized V2 `externalCode` */
const codeOf = (body: Record<string, unknown>) =>
  str(body.statusCode) || str(body.externalCode);

/** The sentence for an error answer: our wording for known codes, otherwise a generic one */
function messageFor(body: Record<string, unknown>, fallback = GENERIC_FAILED) {
  return CUSTOMER_MESSAGE[codeOf(body)] ?? fallback;
}

export const CANCELLED_MESSAGE =
  'You cancelled the payment in bKash and nothing was charged.';
export const FAILED_MESSAGE =
  'bKash did not take the money. You can try paying again.';

async function requestToken(
  ctx: GatewayContext,
  kind: 'grant' | 'refresh',
  refreshToken: string | null,
) {
  const c = ctx.credentials;
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/tokenized/checkout/token/${kind}`,
    timeoutMs: BKASH_TIMEOUT_MS,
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
      timeoutMs: BKASH_TIMEOUT_MS,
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
  const final = paid ? 'PAID' : status === 'PAID' ? 'FAILED' : status;
  return {
    status: final,
    message:
      final === 'CANCELLED'
        ? CANCELLED_MESSAGE
        : final === 'FAILED'
          ? FAILED_MESSAGE
          : undefined,
    amount: paid ? twoDecimals(str(body.amount) || '0') : undefined,
    gatewayTxnId: str(body.trxID) || undefined,
    gatewayRef: paymentId,
    // Our invoice number is the attempt id: a payment that names another is not this order's
    // Execute answers `merchantInvoiceNumber`, Query Payment answers `merchantInvoice` (checked against the real sandbox)
    matchesOrder:
      (str(body.merchantInvoiceNumber) || str(body.merchantInvoice)) ===
      attempt.id,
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
    // bKash: when Execute does not answer within 30 s, ask Query Payment before anything else (never execute twice blind)
    const execute = async () => {
      try {
        return await call(ctx, 'execute', { paymentID: paymentId });
      } catch (error) {
        if (error instanceof GatewayError && error.retryable) return query();
        throw error;
      }
    };
    const refused = (body: Record<string, unknown>): VerifyResult => ({
      status: 'FAILED',
      matchesOrder: true,
      message: messageFor(body),
      gatewayRef: paymentId,
      raw: redact(body) as Record<string, unknown>,
    });

    if (hint?.status === 'PAID') {
      const executed = await execute();
      const code = codeOf(executed);
      if (code === '0000' || ALREADY_DONE.has(code)) {
        // An answer that is not a completed payment (already executed before) is asked again by query
        const body = code === '0000' ? executed : await query();
        return result(body, attempt, paymentId);
      }
      if (code === '503') {
        throw new GatewayError(messageFor(executed), true);
      }
      return refused(executed);
    }

    const status = await query();
    const code = codeOf(status);
    if (code && code !== '0000') {
      if (code === '503') throw new GatewayError(messageFor(status), true);
      // Unknown payment or an error answer: nothing is decided here, the next check asks again
      return {
        status: 'PENDING',
        matchesOrder: true,
        gatewayRef: paymentId,
        raw: redact(status) as Record<string, unknown>,
      };
    }
    const state = str(status.transactionStatus);
    if (
      state === 'Authorized' ||
      (state === 'Initiated' && str(status.verificationStatus) === 'Complete')
    ) {
      // The customer confirmed (bKash has no "Authorized" word: the payment stays Initiated with verificationStatus
      // Complete) but the browser never came back: finish the payment from here
      const executed = await execute();
      const executedCode = codeOf(executed);
      if (executedCode === '0000') return result(executed, attempt, paymentId);
      if (executedCode && !ALREADY_DONE.has(executedCode)) {
        if (executedCode === '503') {
          throw new GatewayError(messageFor(executed), true);
        }
        return refused(executed);
      }
      return result(await query(), attempt, paymentId);
    }
    // bKash keeps a cancelled or failed payment at transactionStatus Initiated with verificationStatus Incomplete, the same
    // as one the customer has not finished, and Execute on it answers 2056. Only the browser's word tells them apart, and
    // it can only close the attempt (never create money), so it is believed here. Without the word the payment stays pending.
    if (
      state === 'Initiated' &&
      (hint?.status === 'CANCELLED' || hint?.status === 'FAILED')
    ) {
      return {
        status: hint.status,
        matchesOrder: true,
        message:
          hint.status === 'CANCELLED' ? CANCELLED_MESSAGE : FAILED_MESSAGE,
        gatewayRef: paymentId,
        raw: redact(status) as Record<string, unknown>,
      };
    }
    return result(status, attempt, paymentId);
  },

  async refund(ctx, input) {
    const sentAt = Date.now();
    let body: Record<string, unknown>;
    try {
      body = await call(ctx, 'payment/refund', {
        paymentID: input.attempt.gatewayRef,
        amount: input.amount,
        trxID: input.attempt.gatewayTxnId,
        sku: 'order',
        reason: input.reason.slice(0, 100),
      });
    } catch (error) {
      if (!(error instanceof GatewayError) || !error.retryable) throw error;
      // No answer: the refund may have gone through. Never send it again; read Refund Status instead
      return refundAfterTimeout(ctx, input, sentAt);
    }
    return refundOutcome(body, input.amount);
  },
};

/** bKash prints times as "2026-12-01T19:14:54:242 GMT+0600" */
function bkashTime(value: unknown): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}):\d+ GMT([+-]\d{4})$/.exec(
    str(value),
  );
  if (!m) return null;
  const time = Date.parse(
    `${m[1]}T${m[2]}${m[3].slice(0, 3)}:${m[3].slice(3)}`,
  );
  return Number.isNaN(time) ? null : time;
}

function refundOutcome(body: Record<string, unknown>, amount: string) {
  const code = codeOf(body);
  if (code === '0000' && str(body.transactionStatus) === 'Completed') {
    // bKash (v1.2.0-beta) answers a second refund of the same payment with the FIRST refund's record: only an answer for
    // the amount we asked for is our refund
    if (twoDecimals(str(body.amount) || '0') !== twoDecimals(amount)) {
      return {
        ok: false,
        message:
          'bKash answered with an earlier refund of this payment, not this one. Check the bKash merchant panel before trying again.',
      };
    }
    return {
      ok: true,
      refundId: str(body.refundTrxID) || str(body.refundTrxId) || undefined,
    };
  }
  return {
    ok: false,
    message: CUSTOMER_MESSAGE[code]
      ? `${CUSTOMER_MESSAGE[code]} Refund it in the bKash merchant panel if needed.`
      : 'bKash refused the refund. Refund it in the bKash merchant panel.',
  };
}

async function refundAfterTimeout(
  ctx: GatewayContext,
  input: Parameters<NonNullable<PaymentGatewayAdapter['refund']>>[1],
  sentAt: number,
) {
  try {
    const status = await call(ctx, 'payment/refund', {
      paymentID: input.attempt.gatewayRef,
      trxID: input.attempt.gatewayTxnId,
    });
    const done = bkashTime(status.completedTime);
    // The record must be for this amount and made after we sent (V1 only shows the first refund of a payment)
    if (
      codeOf(status) === '0000' &&
      str(status.transactionStatus) === 'Completed' &&
      twoDecimals(str(status.amount) || '0') === twoDecimals(input.amount) &&
      done !== null &&
      done >= sentAt - 120_000
    ) {
      return {
        ok: true,
        refundId:
          str(status.refundTrxID) || str(status.refundTrxId) || undefined,
      };
    }
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
  }
  // Unknown: counted as sent so nobody sends it twice; staff confirm it in the bKash merchant panel
  return {
    ok: true,
    pending: true,
    message:
      'bKash did not confirm the refund in time. Check it in the bKash merchant panel before refunding again.',
  };
}
