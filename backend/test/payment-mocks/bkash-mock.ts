import { randomBytes } from 'node:crypto';
import { escapeHtml, html, listen, send } from './http-util';

/**
 * A stand-in for bKash Tokenized Checkout v1.2.0-beta (PLAN 27.2): grant and refresh token with the limit of two calls an
 * hour per app, create, the hosted page, callback with `paymentID` and `status`, execute, query and refund. Business
 * errors are HTTP 200 with a `statusCode` other than "0000", as bKash does. The clock is injectable so the hourly limit can
 * be tested without waiting. Shapes follow bKash's public developer docs; it is a mock, not a recording.
 */
export interface BkashMockOptions {
  /** Fixed port (default: any free one) */
  port?: number;
  username?: string;
  password?: string;
  app_key?: string;
  app_secret?: string;
  now?: () => number;
}

interface Payment {
  paymentID: string;
  amount: string;
  invoice: string;
  callbackURL: string;
  status: 'Initiated' | 'Authorized' | 'Completed' | 'Failed' | 'Cancelled';
  trxID?: string;
  refunds: Array<{ refundTrxId: string; amount: string }>;
  /** What execute / query report as the invoice (a payment that names another order) */
  report_invoice?: string;
  report_amount?: string;
}

const HOUR = 3_600_000;
const str = (v: unknown) =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

export async function startBkashMock(options: BkashMockOptions = {}) {
  const creds = {
    username: options.username ?? 'sandboxTokenizedUser02',
    password: options.password ?? 'sandboxTokenizedUser02@12345',
    app_key: options.app_key ?? '4f6o0cjiki2rfm34kfdadl1eqq',
    app_secret:
      options.app_secret ??
      '2is7hdktrekvrbljjh44ll3d9l1dtjo4pasmjvs5vl5qr3fug4b',
  };
  const clock = { offset: 0 };
  const now = options.now ?? (() => Date.now() + clock.offset);
  const state = {
    grants: [] as number[],
    tokenCalls: 0,
    tokens: new Map<string, { expires: number }>(),
    refreshTokens: new Map<string, number>(),
    calls: [] as string[],
    /** Answer the next N payment API calls with a 503 */
    failNext: 0,
  };
  const payments = new Map<string, Payment>();

  const answerTokens = (res: Parameters<typeof send>[0]) => {
    const id = randomBytes(16).toString('hex');
    const refresh = randomBytes(16).toString('hex');
    state.tokens.set(id, { expires: now() + HOUR });
    state.refreshTokens.set(refresh, now() + 28 * 24 * HOUR);
    send(res, 200, {
      statusCode: '0000',
      statusMessage: 'Successful',
      id_token: id,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: refresh,
    });
  };

  const instance = await listen(async (req, res, { url, json, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);
    const header = (name: string) => String(req.headers[name] ?? '');

    if (
      path === '/tokenized/checkout/token/grant' ||
      path === '/tokenized/checkout/token/refresh'
    ) {
      state.tokenCalls++;
      // Two grant or refresh calls an hour per app; more blocks the app (the mock answers 429)
      state.grants = state.grants.filter((t) => now() - t < HOUR);
      if (state.grants.length >= 2) {
        return send(res, 429, {
          statusCode: '9990',
          statusMessage: 'Too many token requests',
        });
      }
      state.grants.push(now());
      if (
        header('username') !== creds.username ||
        header('password') !== creds.password ||
        json.app_key !== creds.app_key ||
        json.app_secret !== creds.app_secret
      ) {
        return send(res, 200, {
          statusCode: '2001',
          statusMessage: 'Invalid App Key',
        });
      }
      if (
        path.endsWith('/refresh') &&
        !state.refreshTokens.has(String(json.refresh_token))
      ) {
        return send(res, 200, {
          statusCode: '2079',
          statusMessage: 'Invalid refresh token',
        });
      }
      return answerTokens(res);
    }

    const page = /^\/pay\/(TR[A-Z0-9]+)$/.exec(path);
    if (page && req.method === 'GET') {
      const p = payments.get(page[1]);
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      return html(
        res,
        `<h1>bKash (mock)</h1><p>Pay <b>৳${escapeHtml(p.amount)}</b>. Invoice <code>${escapeHtml(p.invoice)}</code></p>
         <form method="post" action="/pay/${p.paymentID}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Confirm payment</button>
         <button name="outcome" value="failure">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/pay\/(TR[A-Z0-9]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const p = payments.get(done[1]);
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      return redirect(
        res,
        p,
        (body.outcome ?? 'success') as 'success' | 'failure' | 'cancel',
      );
    }

    if (path === '/__mock/state') {
      return send(res, 200, {
        tokenCalls: state.tokenCalls,
        calls: state.calls,
        payments: [...payments.values()],
      });
    }
    if (path === '/__mock/clock' && req.method === 'POST') {
      clock.offset += Number(json.advance_ms ?? 0);
      return send(res, 200, { offset: clock.offset });
    }
    if (path === '/__mock/authorize' && req.method === 'POST') {
      // The customer confirmed in bKash but the browser never came back
      const p = payments.get(String(json.paymentID));
      if (!p) return send(res, 404, { error: 'unknown payment' });
      p.status = 'Authorized';
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/tamper' && req.method === 'POST') {
      const p = payments.get(String(json.paymentID));
      if (!p) return send(res, 404, { error: 'unknown payment' });
      if (json.invoice) p.report_invoice = str(json.invoice);
      if (json.amount) p.report_amount = str(json.amount);
      return send(res, 200, { ok: true });
    }

    if (!path.startsWith('/tokenized/checkout/')) {
      return send(res, 404, { error: 'not found' });
    }
    if (state.failNext > 0) {
      state.failNext--;
      return send(res, 503, { error: 'down' });
    }
    const token = state.tokens.get(header('authorization'));
    if (
      !token ||
      token.expires <= now() ||
      header('x-app-key') !== creds.app_key
    ) {
      return send(res, 401, {
        statusCode: '2001',
        statusMessage: 'Invalid token',
      });
    }

    if (path === '/tokenized/checkout/create') {
      const amount = Number(json.amount);
      if (!(amount > 0) || !json.merchantInvoiceNumber || !json.callbackURL) {
        return send(res, 200, {
          statusCode: '2065',
          statusMessage: 'Invalid request',
        });
      }
      if (
        [...payments.values()].some(
          (p) => p.invoice === json.merchantInvoiceNumber,
        )
      ) {
        return send(res, 200, {
          statusCode: '2029',
          statusMessage: 'Duplicate for All Transactions',
        });
      }
      const paymentID = `TR${randomBytes(8).toString('hex').toUpperCase()}`;
      payments.set(paymentID, {
        paymentID,
        amount: amount.toFixed(2),
        invoice: str(json.merchantInvoiceNumber),
        callbackURL: str(json.callbackURL),
        status: 'Initiated',
        refunds: [],
      });
      return send(res, 200, {
        statusCode: '0000',
        statusMessage: 'Successful',
        paymentID,
        bkashURL: `${instance.origin}/pay/${paymentID}`,
        callbackURL: json.callbackURL,
        amount: amount.toFixed(2),
        intent: 'sale',
        currency: 'BDT',
        paymentCreateTime: new Date(now()).toISOString(),
        transactionStatus: 'Initiated',
        merchantInvoiceNumber: json.merchantInvoiceNumber,
      });
    }

    const p = payments.get(String(json.paymentID));
    if (path === '/tokenized/checkout/execute') {
      if (!p) {
        return send(res, 200, {
          statusCode: '2056',
          statusMessage: 'Invalid payment ID',
        });
      }
      if (p.status === 'Completed') {
        return send(res, 200, {
          statusCode: '2062',
          statusMessage: 'The payment has already been completed',
        });
      }
      if (p.status !== 'Authorized') {
        return send(res, 200, {
          statusCode: '2023',
          statusMessage: 'Payment not authorized',
        });
      }
      p.status = 'Completed';
      p.trxID = `TRX${randomBytes(5).toString('hex').toUpperCase()}`;
      return send(res, 200, shape(p, true));
    }
    if (path === '/tokenized/checkout/payment/status') {
      if (!p) {
        return send(res, 200, {
          statusCode: '2056',
          statusMessage: 'Invalid payment ID',
        });
      }
      return send(res, 200, shape(p, p.status === 'Completed'));
    }
    if (path === '/tokenized/checkout/payment/refund') {
      if (!p || p.status !== 'Completed' || p.trxID !== json.trxID) {
        return send(res, 200, {
          statusCode: '2062',
          statusMessage: 'Payment cannot be refunded',
        });
      }
      const left =
        Number(p.amount) -
        p.refunds.reduce((sum, r) => sum + Number(r.amount), 0);
      const want = Number(json.amount);
      if (!(want > 0) || want > left + 0.001) {
        return send(res, 200, {
          statusCode: '2058',
          statusMessage: 'Refund amount exceeds the payment',
        });
      }
      const refundTrxId = `RF${randomBytes(5).toString('hex').toUpperCase()}`;
      p.refunds.push({ refundTrxId, amount: want.toFixed(2) });
      return send(res, 200, {
        statusCode: '0000',
        statusMessage: 'Successful',
        originalTrxId: p.trxID,
        refundTrxId,
        transactionStatus: 'Completed',
        amount: want.toFixed(2),
        currency: 'BDT',
        charge: '0.00',
        completedTime: new Date(now()).toISOString(),
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  function shape(p: Payment, completed: boolean) {
    return {
      statusCode: '0000',
      statusMessage: 'Successful',
      paymentID: p.paymentID,
      trxID: completed ? p.trxID : undefined,
      transactionStatus: p.status,
      amount: p.report_amount ?? p.amount,
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: p.report_invoice ?? p.invoice,
      customerMsisdn: '01619777283',
      paymentExecuteTime: completed ? new Date(now()).toISOString() : undefined,
    };
  }

  function redirect(
    res: Parameters<typeof send>[0],
    p: Payment,
    outcome: 'success' | 'failure' | 'cancel',
  ) {
    if (outcome === 'success') p.status = 'Authorized';
    else p.status = outcome === 'cancel' ? 'Cancelled' : 'Failed';
    const target = new URL(p.callbackURL);
    target.searchParams.set('paymentID', p.paymentID);
    target.searchParams.set('status', outcome);
    res.writeHead(302, { location: target.toString() });
    res.end();
  }

  return { ...instance, creds, state, payments, clock };
}
