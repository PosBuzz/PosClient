import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { asText, escapeHtml, html, listen, send } from './http-util';

/**
 * A stand-in for EPS, Easy Payment System (PLAN 27.2): the HMAC-signed token, initialise and transaction status calls, the
 * hosted page and the browser return (GET with `MerchantTransactionId`, `EPSTransactionId`, `Status`). Like the real sandbox it
 * answers errors with HTTP 200, and an initialised transaction nobody finished reads `Cancel`. Shapes follow the official PHP
 * sample and what the public sandbox answered; this is a mock, not a recording.
 */
export interface EpsMockOptions {
  port?: number;
  merchant_id?: string;
  store_id?: string;
  username?: string;
  password?: string;
  hash_key?: string;
}

interface Txn {
  id: string;
  merchant_tx: string;
  amount: string;
  success_url: string;
  fail_url: string;
  cancel_url: string;
  status: 'Initiated' | 'Success' | 'Failed' | 'Cancel';
  report_amount?: string;
}

export async function startEpsMock(options: EpsMockOptions = {}) {
  const creds = {
    merchant_id: options.merchant_id ?? '11111111-1111-4111-8111-111111111111',
    store_id: options.store_id ?? '22222222-2222-4222-8222-222222222222',
    username: options.username ?? 'eps-mock@example.test',
    password: options.password ?? 'eps-mock-password',
    hash_key: options.hash_key ?? 'mock-eps-hash-key',
  };
  const txns = new Map<string, Txn>();
  const byMerchant = new Map<string, Txn>();
  const tokens = new Set<string>();
  const usedOrders = new Set<string>();
  /** A bad or expired token is a 302 redirect with an empty body on the real sandbox, not a 401 */
  const unauthorised = (res: Parameters<typeof send>[0]) => {
    res.writeHead(302, { location: '/Account/Login' });
    res.end();
  };
  const state = {
    calls: [] as string[],
    tokenCalls: 0,
    failNext: 0,
    expireOnNextCall: false,
  };
  const hash = (value: string) =>
    createHmac('sha512', creds.hash_key).update(value, 'utf8').digest('base64');

  const instance = await listen(async (req, res, { url, json, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);
    const signedOk = (value: string) => req.headers['x-hash'] === hash(value);
    const bearer = /^Bearer (.+)$/.exec(asText(req.headers.authorization));
    const authed = () => {
      if (state.expireOnNextCall) {
        state.expireOnNextCall = false;
        tokens.clear();
      }
      return !!bearer && tokens.has(bearer[1]);
    };

    if (path === '/v1/Auth/GetToken' && req.method === 'POST') {
      state.tokenCalls++;
      const user = asText(json.userName);
      if (!signedOk(user)) {
        // Real sandbox: HTTP 400 for a bad hash
        return send(res, 400, {
          token: null,
          expireDate: null,
          errorMessage: 'Invalid hash provided.',
          errorCode: null,
        });
      }
      if (user !== creds.username || json.password !== creds.password) {
        // Real sandbox: HTTP 200 with a message
        return send(res, 200, {
          token: null,
          expireDate: null,
          errorMessage: 'Invalid login attempt',
          errorCode: null,
        });
      }
      const token = randomBytes(16).toString('hex');
      tokens.add(token);
      return send(res, 200, {
        token,
        expireDate: new Date(Date.now() + 6 * 3600_000).toISOString(),
        errorMessage: null,
        errorCode: null,
      });
    }

    if (path === '/v1/EPSEngine/InitializeEPS' && req.method === 'POST') {
      if (!authed()) return unauthorised(res);
      const merchantTx = asText(json.merchantTransactionId);
      if (!signedOk(merchantTx)) {
        return send(res, 200, {
          TransactionId: null,
          RedirectURL: null,
          ErrorMessage: 'Invalid hash provided.',
          ErrorCode: 'E01',
        });
      }
      const amount = Number(json.totalAmount);
      if (
        json.merchantId !== creds.merchant_id ||
        json.storeId !== creds.store_id ||
        !(amount > 0) ||
        merchantTx.length < 10
      ) {
        return send(res, 200, {
          TransactionId: null,
          RedirectURL: null,
          ErrorMessage: 'Invalid request.',
          ErrorCode: 400,
          FinancialEntityList: null,
        });
      }
      // Real sandbox answers (HTTP 200) when either id was used before, even for a payment nobody finished
      const orderId = asText(json.CustomerOrderId);
      if (byMerchant.has(merchantTx) || usedOrders.has(orderId)) {
        return send(res, 200, {
          TransactionId: null,
          RedirectURL: null,
          ErrorMessage: byMerchant.has(merchantTx)
            ? 'TransactionId already used.'
            : 'Customer OrderId exist',
          ErrorCode: 400,
          FinancialEntityList: null,
        });
      }
      usedOrders.add(orderId);
      const txn: Txn = {
        id: randomUUID(),
        merchant_tx: merchantTx,
        amount: amount.toFixed(2),
        success_url: asText(json.successUrl),
        fail_url: asText(json.failUrl),
        cancel_url: asText(json.cancelUrl),
        status: 'Initiated',
      };
      txns.set(txn.id, txn);
      byMerchant.set(merchantTx, txn);
      return send(res, 200, {
        TransactionId: txn.id,
        RedirectURL: `${instance.origin}/PG?data=${txn.id}`,
        ErrorMessage: null,
        ErrorCode: null,
        FinancialEntityList: null,
      });
    }

    if (
      path === '/v1/EPSEngine/CheckMerchantTransactionStatus' &&
      req.method === 'GET'
    ) {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      if (!authed()) return unauthorised(res);
      const id = url.searchParams.get('merchantTransactionId') ?? '';
      if (!signedOk(id)) {
        return send(res, 200, {
          MerchantTransactionId: null,
          EPSTransactionId: null,
          Status: null,
          TotalAmount: null,
          ErrorMessage: 'Invalid hash provided.',
          ErrorCode: 400,
        });
      }
      const t = byMerchant.get(id);
      if (!t) {
        // Real sandbox: HTTP 200, every field null except the error
        return send(res, 200, {
          MerchantTransactionId: null,
          EPSTransactionId: null,
          Status: null,
          TotalAmount: null,
          StoreAmount: null,
          TransactionDate: null,
          TransactionType: null,
          FinancialEntity: null,
          ErrorCode: 400,
          ErrorMessage: 'Transaction Not Found.',
        });
      }
      const finished = t.status !== 'Initiated';
      return send(res, 200, {
        MerchantTransactionId: t.merchant_tx,
        EPSTransactionId: t.id,
        // An initialised transaction that nobody finished reads "Cancel" in the real sandbox
        Status: wordOf(t.status),
        TotalAmount: t.report_amount ?? t.amount,
        StoreAmount: finished ? t.amount : '0',
        TransactionDate: '01 Dec 2026 06:50:09 PM',
        TransactionType: 'Purchase',
        FinancialEntity: finished ? 'DBBLVisaCard' : null,
        CustomerName: 'Rina Akter',
        CustomerEmail: 'rina@example.com',
        CustomerPhone: '01712345678',
        CustomerAddress: 'House 5',
        ErrorCode: null,
        ErrorMessage: null,
      });
    }

    if (path === '/PG' && req.method === 'GET') {
      const t = txns.get(url.searchParams.get('data') ?? '');
      if (!t) return send(res, 404, 'No such transaction', 'text/plain');
      return html(
        res,
        `<h1>EPS (mock)</h1><p>Pay <b>৳${escapeHtml(t.amount)}</b>. Transaction <code>${escapeHtml(t.merchant_tx)}</code></p>
         <form method="post" action="/PG/${t.id}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/PG\/([0-9a-f-]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const t = txns.get(done[1]);
      if (!t) return send(res, 404, 'No such transaction', 'text/plain');
      settle(t, body.outcome as 'success' | 'fail' | 'cancel');
      const target = new URL(
        t.status === 'Success'
          ? t.success_url
          : t.status === 'Cancel'
            ? t.cancel_url
            : t.fail_url,
      );
      // As the real return: the names and values carry stray spaces ("EPSTransactionId%20=%20123&%20ErrorCode=")
      target.searchParams.set('Status', wordOf(t.status));
      target.searchParams.set('MerchantTransactionId', t.merchant_tx);
      target.searchParams.set('EPSTransactionId ', ` ${t.id} `);
      target.searchParams.set(' ErrorCode', '');
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }

    if (path === '/__mock/complete' && req.method === 'POST') {
      const t = byMerchant.get(body.tran_id);
      if (!t) return send(res, 404, { error: 'unknown transaction' });
      if (body.report_amount) t.report_amount = body.report_amount;
      settle(t, (body.outcome as 'success' | 'fail' | 'cancel') ?? 'success');
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/state') {
      return send(res, 200, {
        calls: state.calls,
        txns: [...txns.values()],
        tokenCalls: state.tokenCalls,
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  /** The words the real status API and return use: "Fail" in the status answer, "Failed" in the return; an unfinished one reads "Cancel" */
  function wordOf(status: Txn['status']) {
    if (status === 'Initiated') return 'Cancel';
    return status === 'Failed' ? 'Fail' : status;
  }

  function settle(t: Txn, outcome: 'success' | 'fail' | 'cancel') {
    t.status =
      outcome === 'success'
        ? 'Success'
        : outcome === 'fail'
          ? 'Failed'
          : 'Cancel';
  }

  return { ...instance, creds, state, txns, byMerchant, tokens };
}
