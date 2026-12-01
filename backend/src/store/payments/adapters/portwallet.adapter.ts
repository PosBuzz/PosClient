import { createHash } from 'node:crypto';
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
import { checkoutUrl } from './common';

const str = text;

/**
 * PortWallet signs every call with the time: `Bearer base64(app_key:md5(secret_key + unix seconds))`. The server checks it
 * against its own clock, so a server whose clock is off is refused (PLAN 13.3).
 */
function authorization(ctx: GatewayContext): string {
  const key = ctx.credentials.app_key ?? '';
  const secret = ctx.credentials.secret_key ?? '';
  const stamp = Math.floor(Date.now() / 1000);
  const digest = createHash('md5').update(`${secret}${stamp}`).digest('hex');
  return `Bearer ${Buffer.from(`${key}:${digest}`).toString('base64')}`;
}

const headers = (ctx: GatewayContext) => ({
  authorization: authorization(ctx),
});

function statusOf(word: string): PayStatus {
  switch (word.trim().toUpperCase()) {
    case 'ACCEPTED':
    case 'PAID':
    case 'COMPLETED':
      return 'PAID';
    case 'CANCELLED':
    case 'CANCELED':
      return 'CANCELLED';
    case 'REJECTED':
    case 'FAILED':
    case 'EXPIRED':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const isSuccess = (body: Record<string, unknown>) =>
  str(body.result).toLowerCase() === 'success';

/** A refused call in plain words: the clock, the keys, or anything else */
function refusal(status: number, body: Record<string, unknown>): string {
  const word = JSON.stringify(body).toLowerCase();
  if (status === 401 || status === 403 || /unauthor|token|expired/.test(word)) {
    return 'Wrong app key or secret key (or this server’s clock is off).';
  }
  return 'PortWallet did not accept the request.';
}

async function createInvoice(ctx: GatewayContext, input: InitiateInput) {
  const response = await ctx.http.request({
    method: 'POST',
    url: `${ctx.baseUrl}/invoice`,
    headers: headers(ctx),
    json: {
      order: {
        amount: Number(input.amount),
        currency: 'BDT',
        redirect_url: input.returnUrl,
        ipn_url: input.ipnUrl,
        reference: input.attemptId,
      },
      product: {
        name: `Order ${input.orderNumber}`,
        description: `Order ${input.orderNumber}`,
      },
      billing: {
        customer: {
          name: input.customer.name,
          email: input.customer.email ?? 'noreply@posbuzz.xyz',
          phone: input.customer.phone,
          address: {
            street: input.customer.address,
            city: input.customer.district || 'Dhaka',
            state: input.customer.district || 'Dhaka',
            zipcode: '1200',
            country: 'BD',
          },
        },
      },
    },
  });
  const data = record(response.body.data);
  const action = record(data.action);
  if (!isSuccess(response.body) || !str(data.invoice_id) || !str(action.url)) {
    throw new GatewayError(refusal(response.status, response.body));
  }
  return { url: checkoutUrl(str(action.url)), invoice: str(data.invoice_id) };
}

/**
 * PortWallet / PortPos (PLAN 13.3): create an invoice, redirect, then ask for the invoice again with the id we stored at
 * start. The IPN address goes with each invoice, so nothing is pasted into a panel. The browser's and the IPN's invoice id
 * are used only to find our attempt; the answer must name that same invoice, and our attempt id when it carries one.
 * Refunds are asynchronous: a request is "pending" until the shop sees it in the PortWallet panel.
 */
export const portwalletAdapter: PaymentGatewayAdapter = {
  id: 'portwallet',
  prismaId: 'PORTWALLET',
  label: 'PortWallet',
  requiredFields: [
    {
      name: 'app_key',
      label: 'App key',
      kind: 'text',
      help: 'From your PortWallet (PortPos) merchant panel.',
    },
    { name: 'secret_key', label: 'Secret key', kind: 'secret' },
  ],
  webhookSetup: 'per-request',

  async testCredentials(ctx) {
    // No "check my keys" call is documented: an invoice for ten taka that nobody pays is what proves the keys
    try {
      await createInvoice(ctx, {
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
      return { ok: true, message: 'Connected to PortWallet.' };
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
        'PortWallet cannot take this amount. Please choose another payment method.',
      );
    }
    const invoice = await createInvoice(ctx, input);
    return { redirectUrl: invoice.url, gatewayRef: invoice.invoice };
  },

  handleCallback(params) {
    return {
      tranId: str(params.reference) || undefined,
      gatewayRef: str(params.invoice_id) || str(params.invoice) || undefined,
      hint: statusOf(str(params.status)),
    };
  },

  async verify(ctx, attempt: AttemptView): Promise<VerifyResult> {
    const invoice = attempt.gatewayRef;
    if (!invoice) {
      return {
        status: 'FAILED',
        matchesOrder: true,
        message: 'No payment was started.',
        raw: {},
      };
    }
    const response = await ctx.http.request({
      method: 'GET',
      url: `${ctx.baseUrl}/invoice/${encodeURIComponent(invoice)}`,
      headers: headers(ctx),
    });
    const body = response.body;
    const raw = redactAnswer(body) as Record<string, unknown>;
    if (response.status === 401 || response.status === 403) {
      throw new GatewayError(refusal(response.status, body), true);
    }
    if (!isSuccess(body)) {
      return { status: 'PENDING', matchesOrder: true, raw };
    }
    const data = record(body.data);
    const order = record(data.order);
    const status = statusOf(str(data.status) || str(order.status));
    const currency = str(order.currency) || str(data.currency);
    const reference = str(order.reference) || str(data.reference);
    const goodCurrency = !currency || currency.toUpperCase() === 'BDT';
    return {
      status,
      amount:
        status === 'PAID' && goodCurrency
          ? twoDecimals(str(order.amount) || str(data.amount) || '0')
          : undefined,
      gatewayTxnId:
        str(data.transaction_id) || str(data.bank_transaction_id) || invoice,
      gatewayRef: invoice,
      matchesOrder:
        str(data.invoice_id) === invoice &&
        (!reference || reference === attempt.id),
      raw,
    };
  },

  async refund(ctx, input) {
    const invoice = input.attempt.gatewayRef;
    if (!invoice) {
      return { ok: false, message: 'This payment has no invoice to refund.' };
    }
    const response = await ctx.http.request({
      method: 'POST',
      url: `${ctx.baseUrl}/invoice/refund/${encodeURIComponent(invoice)}`,
      headers: headers(ctx),
      json: {
        refund: {
          amount: Number(input.amount),
          reason: input.reason.slice(0, 100),
          reference: input.refundKey.slice(0, 30),
        },
      },
    });
    if (!isSuccess(response.body)) {
      return {
        ok: false,
        message:
          'PortWallet did not accept the refund request. Refund it in the PortWallet panel.',
      };
    }
    const refundId = str(record(response.body.data).refund_id) || undefined;
    // An answer that names a refund we already hold is not a new one: it is never counted twice (D-100)
    if (refundId && input.earlierRefundIds?.includes(refundId)) {
      return {
        ok: false,
        message:
          'PortWallet answered with an earlier refund, so no new one was started. Check it in the PortWallet panel.',
      };
    }
    // PortWallet decides later: the refund shows as pending until staff confirm it in the panel
    return { ok: true, pending: true, refundId };
  },
};
