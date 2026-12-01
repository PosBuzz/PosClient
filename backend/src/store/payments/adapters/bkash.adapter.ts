import {
  AttemptView,
  GatewayContext,
  GatewayError,
  PaymentGatewayAdapter,
  PayStatus,
  poisha,
  RefundInput,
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
 * What the customer reads for the bKash error codes a shopper can act on (payment code list, bKash developer docs).
 * Any other code gets the generic sentence, so no internal wording of bKash reaches a customer.
 */
const CUSTOMER_MESSAGE: Record<string, string> = {
  '2006': 'bKash does not accept this amount. Please contact the shop.',
  '2009': 'This bKash number cannot be used. Please try another wallet.',
  '2010': 'The verification code was not correct. Please try again.',
  '2011': 'The PIN was not correct. Please try again.',
  '2013':
    'The verification code was sent too many times. Please try again later.',
  '2014': 'The bKash PIN was wrong. Please try again.',
  '2015': 'Wrong PIN was entered too many times. Please try again later.',
  '2016': 'The verification code was wrong. Please try again.',
  '2017':
    'Wrong verification code was entered too many times. Please try again later.',
  '2018': 'The verification code has expired. Please start the payment again.',
  '2019': 'The PIN entry time has expired. Please start the payment again.',
  '2023': 'Your bKash balance is not enough for this payment.',
  '2029':
    'bKash refused this as a repeat of a recent payment. Please wait a few minutes and try again.',
  '2056':
    'This payment can no longer be completed. Please start the payment again.',
  '2057': 'This number has no bKash account. Please try another wallet.',
  '2058': 'This bKash number is not a customer wallet. Please try another.',
  '2068': 'This payment was already completed.',
  '2069': 'This payment was cancelled.',
  '503': 'bKash is under maintenance. Please try again later.',
};
/** What shop staff read when a refund is refused (refund code list): 2023 here is the shop's own balance */
const REFUND_MESSAGE: Record<string, string> = {
  '2023': 'The shop bKash balance is not enough for this refund.',
  '2070': 'bKash does not know this transaction.',
  '2071': 'It is too late to refund this payment through bKash.',
  '2072': 'The refund amount is not valid for this payment.',
  '2074': 'bKash cannot reverse this transaction.',
  '2077': 'bKash does not know this transaction.',
  '2080': 'This bKash account is not allowed to refund.',
  '2081': 'The state of one of the bKash accounts does not allow a refund.',
  '2082': 'This bKash merchant account is not allowed to refund.',
  '2127': 'The payment is not completed yet, so it cannot be refunded.',
  '503': 'bKash is under maintenance. Please try again later.',
};
const GENERIC_FAILED = 'bKash did not complete the payment.';
/** Codes that say bKash could not tell: ask Query Payment instead of calling the payment failed */
const UNDECIDED = new Set(['', '2003', '2020', '2024', '9999']);

/** Tokenized V2 is chosen by the base URL ending in `/v2`; anything else speaks legacy Tokenized v1.2.0-beta */
const isV2 = (ctx: GatewayContext) => /\/v2$/.test(ctx.baseUrl);
const PATHS = {
  v1: {
    grant: 'tokenized/checkout/token/grant',
    refresh: 'tokenized/checkout/token/refresh',
    create: 'tokenized/checkout/create',
    execute: 'tokenized/checkout/execute',
    query: 'tokenized/checkout/payment/status',
    refund: 'tokenized/checkout/payment/refund',
    refundStatus: 'tokenized/checkout/payment/refund',
  },
  v2: {
    grant: 'tokenized-checkout/auth/grant-token',
    refresh: 'tokenized-checkout/auth/refresh-token',
    create: 'tokenized-checkout/payment/create',
    execute: 'tokenized-checkout/payment/execute',
    query: 'tokenized-checkout/query/payment',
    refund: 'tokenized-checkout/refund/payment/transaction',
    refundStatus: 'tokenized-checkout/refund/payment/status',
  },
} as const;
type Operation = keyof (typeof PATHS)['v1'];
const urlOf = (ctx: GatewayContext, operation: Operation) =>
  `${ctx.baseUrl}/${PATHS[isV2(ctx) ? 'v2' : 'v1'][operation]}`;
/** V2 spells the ids `paymentId` / `trxId`; V1 `paymentID` / `trxID` */
const idOf = (ctx: GatewayContext, paymentId: string | null) =>
  isV2(ctx) ? { paymentId } : { paymentID: paymentId };

/**
 * A V2 answer in V1's words, so one reading serves both: success carries no `statusCode`, errors are HTTP 400 with
 * `externalCode` / `errorMessageEn`.
 */
function fromV2(status: number, body: Record<string, unknown>) {
  const ok = status < 300 && !body.externalCode;
  return {
    ...body,
    statusCode:
      str(body.externalCode) || str(body.statusCode) || (ok ? '0000' : ''),
    statusMessage: str(body.errorMessageEn) || str(body.statusMessage),
    paymentID: body.paymentId ?? body.paymentID,
    trxID: body.trxId ?? body.trxID,
  } as Record<string, unknown>;
}

/** bKash code of an error answer */
const codeOf = (body: Record<string, unknown>) =>
  str(body.statusCode) || str(body.externalCode);

/** The sentence for an error answer: our wording for known codes, otherwise a generic one */
function messageFor(body: Record<string, unknown>, fallback = GENERIC_FAILED) {
  return CUSTOMER_MESSAGE[codeOf(body)] ?? fallback;
}

/** For staff: our sentence when there is one, plus bKash's own short English text and code */
function refundRefusal(body: Record<string, unknown>) {
  const code = codeOf(body);
  const own = str(body.statusMessage || body.errorMessageEn)
    .replace(/[^A-Za-z0-9 .,'-]/g, '')
    .slice(0, 100)
    .trim();
  const said = code
    ? ` (bKash code ${code}${own ? `: ${own.replace(/\.$/, '')}` : ''})`
    : '';
  return `${REFUND_MESSAGE[code] ?? 'bKash refused the refund.'}${said}. Refund it in the bKash merchant panel if needed.`.replace(
    /\.(?= \(bKash)/,
    '',
  );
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
    url: urlOf(ctx, kind),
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
  operation: Operation,
  json: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = await ctx.tokens.token((kind, refresh) =>
    requestToken(ctx, kind, refresh),
  );
  const send = (idToken: string) =>
    ctx.http.request({
      method: 'POST',
      url: urlOf(ctx, operation),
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
  return isV2(ctx) ? fromV2(response.status, response.body) : response.body;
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
 * bKash Tokenized Checkout, V2 or legacy v1.2.0-beta by base URL (PLAN 13.3, D-100): grant token, create, redirect, then **execute** (mandatory). Tokens come from the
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
  // bKash can send payment notices (Amazon SNS) to a URL that bKash support sets up; nothing here depends on it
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
      // V1 names the checkout mode; V2 has no such field
      ...(isV2(ctx) ? {} : { mode: '0011' }),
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
      throw new GatewayError(
        messageFor(body, 'bKash did not accept the request.'),
      );
    }
    return { redirectUrl: str(body.bkashURL), gatewayRef: str(body.paymentID) };
  },

  handleCallback(params) {
    const word = str(params.status).toLowerCase();
    return {
      // Only the instant payment notification names our invoice; the browser return carries the payment id
      tranId: str(params.merchantInvoiceNumber) || undefined,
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

    const query = async () => call(ctx, 'query', idOf(ctx, paymentId));
    // bKash: when Execute does not answer within 30 s, ask Query Payment before anything else (never execute twice blind)
    const execute = async () => {
      try {
        return await call(ctx, 'execute', idOf(ctx, paymentId));
      } catch (error) {
        if (!(error instanceof GatewayError) || !error.retryable) throw error;
        // Only a record of the payment says anything here: Query Payment lags behind Execute and can answer 2033
        // "Transaction Not Found" for a completed payment, so its error answers are "not known yet", never a refusal
        const asked = await query();
        return ['0000', '503'].includes(codeOf(asked))
          ? asked
          : { ...asked, statusCode: '', externalCode: '' };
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
      if (code === '0000' || ALREADY_DONE.has(code) || UNDECIDED.has(code)) {
        // An answer that is not a completed payment (already executed before, or bKash could not say) is asked by query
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
    if (code !== '0000') {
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
      if (!ALREADY_DONE.has(executedCode) && !UNDECIDED.has(executedCode)) {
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
      body = await call(ctx, 'refund', {
        ...idOf(ctx, input.attempt.gatewayRef),
        ...(isV2(ctx)
          ? { refundAmount: input.amount, trxId: input.attempt.gatewayTxnId }
          : { amount: input.amount, trxID: input.attempt.gatewayTxnId }),
        sku: 'order',
        reason: input.reason.slice(0, 100),
      });
    } catch (error) {
      if (!(error instanceof GatewayError) || !error.retryable) throw error;
      // No answer: the refund may have gone through. Never send it again; read Refund Status instead
      return refundAfterTimeout(ctx, input, sentAt);
    }
    return refundOutcome(body, input);
  },

  refundStatusByPayment: true,

  /**
   * Refund Status of a refund bKash may or may not have made (we sent it and got no answer, or never kept its id). V2 lists
   * every refund of the payment, V1 shows one record. A record is ours only when it is Completed, has exactly our amount,
   * is not one we already hold for another refund and, without our own refund id, was completed after we sent. Anything
   * else, an error answer included, is "not yet": bKash's status lags its refunds, so absence is never read as failure.
   */
  async refundStatus(ctx, input) {
    const status = await call(ctx, 'refundStatus', {
      ...idOf(ctx, input.attempt.gatewayRef),
      ...(isV2(ctx)
        ? { trxId: input.attempt.gatewayTxnId }
        : { trxID: input.attempt.gatewayTxnId }),
    });
    if (codeOf(status) !== '0000') return { state: 'PENDING' };
    const records = Array.isArray(status.refundTransactions)
      ? (status.refundTransactions as Record<string, unknown>[])
      : [status];
    const ours = records.find((record) => {
      const id = refundIdOf(record);
      const done = bkashTime(record.completedTime);
      if (
        isNewRefund(record, {
          attempt: input.attempt,
          amount: input.amount,
          reason: '',
          refundKey: '',
          earlierRefundIds: input.earlierRefundIds,
        }) !== 'new'
      ) {
        return false;
      }
      if (input.refundId) return id === input.refundId;
      return id !== '' && done !== null && done >= input.requestedAt - 120_000;
    });
    return ours
      ? { state: 'DONE', refundId: refundIdOf(ours) }
      : { state: 'PENDING' };
  },
};

/** bKash prints times as "2026-12-01T19:14:54:242 GMT+0600" (Refund Status V2 may leave the zone out: it is Dhaka) */
function bkashTime(value: unknown): number | null {
  const m =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}):\d+(?: GMT([+-]\d{4}))?$/.exec(
      str(value),
    );
  if (!m) return null;
  const zone = m[3] ?? '+0600';
  const time = Date.parse(
    `${m[1]}T${m[2]}${zone.slice(0, 3)}:${zone.slice(3)}`,
  );
  return Number.isNaN(time) ? null : time;
}

const refundIdOf = (body: Record<string, unknown>) =>
  str(body.refundTrxID) || str(body.refundTrxId);

/** One refund record, V1 or V2, if it is a completed refund of `amount` that we have not recorded before */
function isNewRefund(
  record: Record<string, unknown>,
  input: RefundInput,
): 'new' | 'earlier' | 'not-completed' {
  const state = str(record.transactionStatus || record.refundTransactionStatus);
  if (state !== 'Completed') return 'not-completed';
  const amount = str(record.refundAmount || record.amount) || '0';
  // bKash (v1.2.0-beta) answers a second refund of the same payment with the FIRST refund's record, even when the
  // amounts are equal: an id we already hold, or another amount, is not our refund
  if (
    twoDecimals(amount) !== twoDecimals(input.amount) ||
    input.earlierRefundIds?.includes(refundIdOf(record))
  ) {
    return 'earlier';
  }
  return 'new';
}

function refundOutcome(body: Record<string, unknown>, input: RefundInput) {
  if (codeOf(body) === '0000') {
    const verdict = isNewRefund(body, input);
    if (verdict === 'new') {
      return { ok: true, refundId: refundIdOf(body) || undefined };
    }
    if (verdict === 'earlier') {
      return {
        ok: false,
        message:
          'bKash answered with an earlier refund of this payment, not this one. Check the bKash merchant panel before trying again.',
      };
    }
  }
  return { ok: false, message: refundRefusal(body) };
}

async function refundAfterTimeout(
  ctx: GatewayContext,
  input: RefundInput,
  sentAt: number,
) {
  try {
    const status = await call(ctx, 'refundStatus', {
      ...idOf(ctx, input.attempt.gatewayRef),
      ...(isV2(ctx)
        ? { trxId: input.attempt.gatewayTxnId }
        : { trxID: input.attempt.gatewayTxnId }),
    });
    // V2 lists every refund of the payment; V1 shows one record
    const records = Array.isArray(status.refundTransactions)
      ? (status.refundTransactions as Record<string, unknown>[])
      : [status];
    // The record must be for this amount and made after we sent
    const ours = records.find((r) => {
      const done = bkashTime(r.completedTime);
      return (
        isNewRefund(r, input) === 'new' &&
        done !== null &&
        done >= sentAt - 120_000
      );
    });
    if (codeOf(status) === '0000' && ours) {
      return { ok: true, refundId: refundIdOf(ours) || undefined };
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
