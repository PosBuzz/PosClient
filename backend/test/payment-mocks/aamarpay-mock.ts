import { randomBytes } from 'node:crypto';
import { autoPost, escapeHtml, html, listen, send, asText } from './http-util';

/**
 * A stand-in for aamarPay (PLAN 27.2): the JSON session call, the hosted page, the unsigned POST back to the shop's success,
 * fail and cancel URLs, an optional IPN, and the transaction search API. Field names follow the public docs, which are thin:
 * this is a mock, not a recording, and the real answers are checked at the live pilot.
 */
export interface AamarpayMockOptions {
  port?: number;
  store_id?: string;
  signature_key?: string;
  ipn?: 'off' | 'before-return' | 'after-return';
}

interface Payment {
  track: string;
  tran_id: string;
  amount: string;
  success_url: string;
  fail_url: string;
  cancel_url: string;
  status: 'Pending' | 'Successful' | 'Failed' | 'Cancelled';
  pg_txnid?: string;
  bank_txn?: string;
  /** What the search API reports as `amount_original` (a tampered or mismatching payment) */
  report_amount?: string;
}

export async function startAamarpayMock(options: AamarpayMockOptions = {}) {
  const creds = {
    store_id: options.store_id ?? 'aamarmockstore',
    signature_key: options.signature_key ?? 'mock-aamarpay-signature-key',
  };
  const payments = new Map<string, Payment>();
  const byTran = new Map<string, Payment>();
  const state = {
    ipn: options.ipn ?? 'before-return',
    calls: [] as string[],
    failNext: 0,
  };
  const authOk = (get: (k: string) => string | null | undefined) =>
    get('store_id') === creds.store_id &&
    get('signature_key') === creds.signature_key;

  const instance = await listen(async (req, res, { url, body, json }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);

    if (path === '/jsonpost.php' && req.method === 'POST') {
      if (!authOk((k) => json[k] as string)) {
        // aamarPay answers a refused store with a bare string
        return send(res, 200, {
          result: false,
          message: 'Invalid Signature Key',
        });
      }
      const tran = asText(json.tran_id);
      const amount = Number(json.amount);
      if (!tran || !(amount > 0)) {
        return send(res, 200, { result: 'false', error: 'Invalid request' });
      }
      // Real sandbox: a repeated tran_id is accepted and opens a second session; the check API then reports the latest
      const track = `AAM${randomBytes(8).toString('hex').toUpperCase()}`;
      const payment: Payment = {
        track,
        tran_id: tran,
        amount: amount.toFixed(2),
        success_url: asText(json.success_url),
        fail_url: asText(json.fail_url),
        cancel_url: asText(json.cancel_url),
        status: 'Pending',
      };
      payments.set(track, payment);
      byTran.set(tran, payment);
      return send(res, 200, {
        result: 'true',
        payment_url: `${instance.origin}/paynow.php?track=${track}`,
      });
    }

    if (path === '/paynow.php' && req.method === 'GET') {
      const p = payments.get(url.searchParams.get('track') ?? '');
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      return html(
        res,
        `<h1>aamarPay (mock)</h1><p>Pay <b>৳${escapeHtml(p.amount)}</b>. Transaction <code>${escapeHtml(p.tran_id)}</code></p>
         <form method="post" action="/paynow/${p.track}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/paynow\/([A-Z0-9]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const p = payments.get(done[1]);
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      settle(p, body.outcome as 'success' | 'fail' | 'cancel');
      if (state.ipn === 'before-return') await postIpn(p);
      const target =
        p.status === 'Successful'
          ? p.success_url
          : p.status === 'Cancelled'
            ? p.cancel_url
            : p.fail_url;
      if (p.status === 'Cancelled') {
        // The real cancel link is a bare GET to the shop's address: no fields at all
        res.writeHead(302, { location: target });
        res.end();
        return;
      }
      autoPost(res, target, browserFields(p));
      if (state.ipn === 'after-return') setTimeout(() => void postIpn(p), 200);
      return;
    }

    if (path === '/api/v1/trxcheck/request.php') {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      const q = url.searchParams;
      if (!authOk((k) => q.get(k))) {
        return send(res, 200, 'Invalid Store ID or Signature Key');
      }
      const p = byTran.get(q.get('request_id') ?? '');
      if (!p) {
        return send(res, 200, {
          request_id: q.get('request_id'),
          status: 'Invalid-Data',
        });
      }
      // As the real check: a cancel is never recorded, it reads like a payment nobody has made
      const unpaid = p.status === 'Pending' || p.status === 'Cancelled';
      return send(res, 200, {
        pg_txnid: p.track,
        mer_txnid: p.tran_id,
        risk_title: 'Safe',
        risk_level: '0',
        cus_name: 'Rina Akter',
        cus_email: 'rina@example.com',
        cus_phone: '01712345678',
        cus_add1: 'House 5',
        desc: 'Order',
        merchant_id: creds.store_id,
        store_id: creds.store_id,
        amount: p.amount,
        amount_bdt: p.amount,
        amount_original: p.report_amount ?? p.amount,
        amount_currency: p.amount,
        pay_status: unpaid ? 'Not-Available' : p.status,
        status_code: p.status === 'Successful' ? '2' : unpaid ? '0' : '7',
        status_title: unpaid
          ? 'Payment Not Yet Received'
          : p.status === 'Successful'
            ? 'Successful Transaction'
            : 'Failed Transaction',
        bank_trxid: p.bank_txn ?? 'Not-Available',
        store_amount: p.status === 'Successful' ? '24.19' : '0',
        rec_amount: p.status === 'Successful' ? '24.19' : '0',
        currency: 'BDT',
        currency_merchant: 'BDT',
        opt_a: 'Not-Available',
        date: '2026-12-01 19:27:27',
      });
    }

    if (path === '/__mock/complete' && req.method === 'POST') {
      const p = byTran.get(body.tran_id);
      if (!p) return send(res, 404, { error: 'unknown tran_id' });
      if (body.report_amount) p.report_amount = body.report_amount;
      settle(p, (body.outcome as 'success' | 'fail' | 'cancel') ?? 'success');
      if (state.ipn !== 'off') await postIpn(p);
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/ipn-target' && req.method === 'POST') {
      ipnTargets.set('default', body.url);
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/state') {
      return send(res, 200, {
        calls: state.calls,
        payments: [...payments.values()],
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  function settle(p: Payment, outcome: 'success' | 'fail' | 'cancel') {
    if (outcome === 'success') {
      p.status = 'Successful';
      p.pg_txnid = `AAM${randomBytes(6).toString('hex').toUpperCase()}`;
      p.bank_txn = `BNK${randomBytes(5).toString('hex').toUpperCase()}`;
    } else {
      p.status = outcome === 'fail' ? 'Failed' : 'Cancelled';
      p.pg_txnid = p.track;
    }
  }

  const browserFields = (p: Payment) => ({
    mer_txnid: p.tran_id,
    pg_txnid: p.pg_txnid ?? '',
    pay_status: p.status,
    status_code: p.status === 'Successful' ? '2' : '7',
    amount: p.amount,
    amount_original: p.amount,
    store_amount: p.status === 'Successful' ? '24.19' : '',
    currency: 'BDT',
    bank_txn: p.bank_txn ?? '',
    store_id: creds.store_id,
    cus_name: 'Rina Akter',
  });

  /** The IPN is set up by aamarPay support for the shop, so the mock posts to the address a test registers */
  async function postIpn(p: Payment) {
    const target = ipnTargets.get('default');
    if (!target) return;
    await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(browserFields(p)).toString(),
    }).catch(() => undefined);
  }
  const ipnTargets = new Map<string, string>();

  return { ...instance, creds, state, payments, byTran, ipnTargets };
}
