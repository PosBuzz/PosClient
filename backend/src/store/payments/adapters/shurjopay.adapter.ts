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

const WRONG_LOGIN = 'Wrong username or password.';
/** The documented token life is unclear (15 minutes or an hour): the shorter is assumed */
const TOKEN_MAX_SECONDS = 900;
const PLACEHOLDER_POST_CODE = '1200';
const PLACEHOLDER_IP = '127.0.0.1';

/** What we cache as "the token": ShurjoPay's own store id must travel with it into the payment call */
const pack = (storeId: string, token: string) => `${storeId}|${token}`;
function unpack(value: string): { storeId: string; token: string } {
  const at = value.indexOf('|');
  return { storeId: value.slice(0, at), token: value.slice(at + 1) };
}

async function requestToken(ctx: GatewayContext) {
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/get_token`,
    json: {
      username: ctx.credentials.username ?? '',
      password: ctx.credentials.password ?? '',
    },
  });
  const body = response.body;
  if (!str(body.token) || (str(body.sp_code) && str(body.sp_code) !== '200')) {
    throw new GatewayError(WRONG_LOGIN);
  }
  return {
    token: pack(str(body.store_id), str(body.token)),
    refresh: null,
    expiresInSeconds: Math.min(
      Number(body.expires_in) || TOKEN_MAX_SECONDS,
      TOKEN_MAX_SECONDS,
    ),
  };
}

/** A call with the shop's cached token; a 401 means ShurjoPay ended it early, so one fresh token is used once */
async function call(
  ctx: GatewayContext,
  path: string,
  json: (auth: { storeId: string; token: string }) => unknown,
) {
  const send = (packed: string) => {
    const auth = unpack(packed);
    return ctx.http.request({
      method: 'POST',
      url: `${ctx.baseUrl}${path}`,
      headers: { authorization: `Bearer ${auth.token}` },
      // `secret-pay` repeats the token in the body, so a replaced token has to be replaced there too
      json: json(auth),
    });
  };
  const get = () => ctx.tokens.token(() => requestToken(ctx));
  let response = await send(await get());
  // Observed on the sandbox: an expired or wrong token is HTTP 200 with sp_code 1064 "Unauthorized", not a 401
  if (response.status === 401 || str(response.body.sp_code) === '1064') {
    await ctx.tokens.invalidate();
    response = await send(await get());
  }
  return response.body;
}

/** The pause before starting a payment a second time, in milliseconds (none in tests) */
const START_RETRY_PAUSE_MS = process.env.NODE_ENV === 'test' ? 0 : 600;

/**
 * Starting a payment is safe to ask twice: nothing is charged until the customer pays on the page, and the attempt keeps the
 * checkout address of the answer it got. ShurjoPay's sandbox now and then answers with a page that is not JSON or with a
 * server error; seen on staging as a customer's retry within seconds failing with "an answer we could not read". One more
 * try after a short pause hides it. Only a failure that asking again can fix is repeated; a refusal never is.
 */
async function startedTwice<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof GatewayError) || !error.retryable) throw error;
    await new Promise((resolve) => setTimeout(resolve, START_RETRY_PAUSE_MS));
    return run();
  }
}

/** The answer of the verification API is a list; ours is the first record */
function firstRecord(
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  const list = Array.isArray(body.value)
    ? body.value
    : Array.isArray(body.data)
      ? body.data
      : [body];
  const item = list[0];
  return item && typeof item === 'object'
    ? (item as Record<string, unknown>)
    : null;
}

function statusOf(record: Record<string, unknown>): PayStatus {
  const code = str(record.sp_code);
  const word = (
    str(record.transaction_status) ||
    str(record.bank_status) ||
    ''
  ).toLowerCase();
  if (code === '1000') {
    // A success code with a status word that says otherwise is not a payment
    return !word || ['completed', 'success', 'paid'].includes(word)
      ? 'PAID'
      : 'PENDING';
  }
  // 1061 is what the sandbox answers for a customer's cancel (word "Cancel"/"Canceled"); 1002 is the documented code
  if (code === '1002' || code === '1061' || /cancel/.test(word)) {
    return 'CANCELLED';
  }
  if (code === '1001' || /fail|expire|declin/.test(word)) return 'FAILED';
  return 'PENDING';
}

/**
 * ShurjoPay (PLAN 13.3): token, then secret-pay, then redirect. Its IPN (https://shurjopay.com.bd/frontend-developers/ipn-setup)
 * is a POST that names only ShurjoPay's order id, to an address the shop gives them; the browser return names the same id. The id we
 * stored at start (`sp_order_id`) is what the verification API is asked about, and its answer must name our attempt as
 * `customer_order_id`. No refund call: ShurjoPay's refund API is not in its public documentation.
 */
export const shurjopayAdapter: PaymentGatewayAdapter = {
  id: 'shurjopay',
  prismaId: 'SHURJOPAY',
  label: 'ShurjoPay',
  requiredFields: [
    { name: 'username', label: 'Username', kind: 'text' },
    { name: 'password', label: 'Password', kind: 'secret' },
    {
      name: 'prefix',
      label: 'Order prefix',
      kind: 'text',
      help: 'The 2 to 5 letter prefix ShurjoPay gave your merchant account.',
    },
  ],
  // The shop asks ShurjoPay to post notices to its address; payments are also confirmed on the return and by the recheck job
  webhookSetup: 'ask-support',

  async testCredentials(ctx) {
    try {
      await ctx.tokens.token(() => requestToken(ctx));
      return { ok: true, message: 'Connected to ShurjoPay.' };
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
        'ShurjoPay cannot take this amount. Please choose another payment method.',
      );
    }
    const body = await startedTwice(() =>
      call(ctx, '/secret-pay', ({ storeId, token }) => ({
        prefix: ctx.credentials.prefix ?? '',
        token,
        store_id: storeId,
        return_url: input.returnUrl,
        cancel_url: input.returnUrl,
        amount: input.amount,
        order_id: input.attemptId,
        currency: 'BDT',
        customer_name: input.customer.name,
        customer_address: input.customer.address,
        customer_phone: input.customer.phone,
        customer_city: input.customer.district || 'Dhaka',
        customer_email: input.customer.email ?? 'noreply@posbuzz.xyz',
        // Required by ShurjoPay and not collected at checkout: fixed values (listed for the pilot)
        customer_post_code: PLACEHOLDER_POST_CODE,
        client_ip: input.clientIp ?? PLACEHOLDER_IP,
      })),
    );
    if (!str(body.checkout_url) || !str(body.sp_order_id)) {
      throw new GatewayError('ShurjoPay did not accept the request.');
    }
    return {
      redirectUrl: checkoutUrl(str(body.checkout_url)),
      gatewayRef: str(body.sp_order_id),
    };
  },

  handleCallback(params) {
    // The return carries only ShurjoPay's order id, and says nothing about the outcome
    return {
      gatewayRef: str(params.order_id) || undefined,
      hint: 'PENDING',
    };
  },

  async verify(ctx, attempt: AttemptView): Promise<VerifyResult> {
    // The id stored at start, never the one in the browser's address
    const orderId = attempt.gatewayRef;
    if (!orderId) {
      return {
        status: 'FAILED',
        matchesOrder: true,
        message: 'No payment was started.',
        raw: {},
      };
    }
    const body = await call(ctx, '/verification', () => ({
      order_id: orderId,
    }));
    const raw = redactAnswer(body) as Record<string, unknown>;
    const record = firstRecord(body);
    if (!record || !str(record.sp_code)) {
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    const status = statusOf(record);
    // An unknown order id answers sp_code 1011 with no `customer_order_id`: nothing to match, not a mismatch
    if (status === 'PENDING' && !str(record.customer_order_id)) {
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    const currency = str(record.currency);
    // `payable_amount` is the order's amount; `amount` can carry the gateway's charge
    const reported = str(record.payable_amount) || str(record.amount);
    const goodCurrency = !currency || currency.toUpperCase() === 'BDT';
    return {
      status,
      amount:
        status === 'PAID' && goodCurrency
          ? twoDecimals(reported || '0')
          : undefined,
      gatewayTxnId:
        str(record.bank_trx_id) || str(record.invoice_no) || undefined,
      gatewayRef: orderId,
      matchesOrder:
        str(record.customer_order_id) === attempt.id &&
        (!str(record.order_id) || str(record.order_id) === orderId),
      raw,
    };
  },
};
