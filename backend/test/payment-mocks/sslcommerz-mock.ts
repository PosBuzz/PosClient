import { randomBytes } from 'node:crypto';
import { autoPost, escapeHtml, html, listen, send } from './http-util';

/**
 * A stand-in for SSLCommerz (PLAN 27.2): the session API, the hosted payment page, the validation API, the transaction query
 * and the refund API, with the answers' real field names. It also posts the IPN, optionally before the browser returns
 * (the race the pipeline has to survive). Shapes follow SSLCommerz's public developer docs; it is a mock, not a recording.
 */
export interface SslMockOptions {
  /** Fixed port (default: any free one) */
  port?: number;
  store_id?: string;
  store_passwd?: string;
  /** Post the IPN to the shop when the customer completes, before sending the browser back */
  ipn?: 'off' | 'before-return' | 'after-return';
}

interface Session {
  key: string;
  tran_id: string;
  amount: string;
  success_url: string;
  fail_url: string;
  cancel_url: string;
  ipn_url: string;
  status: 'PENDING' | 'VALID' | 'VALIDATED' | 'FAILED' | 'CANCELLED';
  val_id?: string;
  bank_tran_id?: string;
  refunds: Array<{ ref: string; amount: string; status: string }>;
  /** What val_id reports as `amount` (a tampered or mismatching payment) */
  report_amount?: string;
}

export async function startSslcommerzMock(options: SslMockOptions = {}) {
  const creds = {
    store_id: options.store_id ?? 'teststore001',
    store_passwd: options.store_passwd ?? 'teststore001@ssl',
  };
  const sessions = new Map<string, Session>();
  const byTran = new Map<string, Session>();
  const byVal = new Map<string, Session>();
  const state = {
    ipn: options.ipn ?? 'before-return',
    calls: [] as string[],
    /** Answer the next N validation / query calls with a server error (gateway down) */
    failNext: 0,
    /** Make the next refund answer `processing` */
    refundProcessing: false,
  };

  const authOk = (q: URLSearchParams | Record<string, string>) => {
    const get = (k: string) =>
      (q instanceof URLSearchParams ? q.get(k) : q[k]) ?? '';
    return (
      get('store_id') === creds.store_id &&
      get('store_passwd') === creds.store_passwd
    );
  };

  const instance = await listen(async (req, res, { url, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);
    if (path === '/gwprocess/v4/api.php' && req.method === 'POST') {
      if (!authOk(body)) {
        return send(res, 200, {
          status: 'FAILED',
          failedreason: 'Store Credential Error Or Store is De-active',
          sessionkey: '',
          GatewayPageURL: '',
        });
      }
      const amount = Number(body.total_amount);
      if (
        !(amount >= 10 && amount <= 500000) ||
        !body.tran_id ||
        body.tran_id.length > 30
      ) {
        return send(res, 200, {
          status: 'FAILED',
          failedreason: 'Invalid amount or transaction id',
          sessionkey: '',
          GatewayPageURL: '',
        });
      }
      if (byTran.has(body.tran_id)) {
        return send(res, 200, {
          status: 'FAILED',
          failedreason: 'Duplicate transaction id',
          sessionkey: '',
          GatewayPageURL: '',
        });
      }
      const key = randomBytes(12).toString('hex').toUpperCase();
      const session: Session = {
        key,
        tran_id: body.tran_id,
        amount: amount.toFixed(2),
        success_url: body.success_url,
        fail_url: body.fail_url,
        cancel_url: body.cancel_url,
        ipn_url: body.ipn_url,
        status: 'PENDING',
        refunds: [],
      };
      sessions.set(key, session);
      byTran.set(session.tran_id, session);
      return send(res, 200, {
        status: 'SUCCESS',
        failedreason: '',
        sessionkey: key,
        GatewayPageURL: `${instance.origin}/pay/${key}`,
        storeBanner: '',
        storeLogo: '',
      });
    }

    const page = /^\/pay\/([A-F0-9]+)$/.exec(path);
    if (page && req.method === 'GET') {
      const s = sessions.get(page[1]);
      if (!s) return send(res, 404, 'No such session', 'text/plain');
      return html(
        res,
        `<h1>SSLCommerz (mock)</h1><p>Pay <b>৳${escapeHtml(s.amount)}</b> to the shop. Transaction <code>${escapeHtml(s.tran_id)}</code></p>
         <form method="post" action="/pay/${s.key}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/pay\/([A-F0-9]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const s = sessions.get(done[1]);
      if (!s) return send(res, 404, 'No such session', 'text/plain');
      await complete(s, body.outcome as 'success' | 'fail' | 'cancel', res);
      return;
    }

    if (path === '/validator/api/validationserverAPI.php') {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      if (!authOk(url.searchParams)) {
        return send(res, 200, { status: 'INVALID_TRANSACTION' });
      }
      const s = byVal.get(url.searchParams.get('val_id') ?? '');
      if (!s) return send(res, 200, { status: 'INVALID_TRANSACTION' });
      const first = s.status === 'VALID';
      if (first) s.status = 'VALIDATED';
      return send(res, 200, {
        status: first ? 'VALID' : 'VALIDATED',
        tran_date: new Date().toISOString(),
        tran_id: s.tran_id,
        val_id: s.val_id,
        amount: s.report_amount ?? s.amount,
        store_amount: s.amount,
        currency: 'BDT',
        bank_tran_id: s.bank_tran_id,
        card_type: 'BKASH-BKash',
        risk_level: '0',
        risk_title: 'Safe',
      });
    }

    if (path === '/validator/api/merchantTransIDvalidationAPI.php') {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      const q = url.searchParams;
      if (!authOk(q)) {
        return send(res, 200, { APIConnect: 'INVALID_CREDENTIAL' });
      }
      if (q.get('bank_tran_id')) {
        const s = [...sessions.values()].find(
          (x) => x.bank_tran_id === q.get('bank_tran_id'),
        );
        if (!s || s.status === 'PENDING') {
          return send(res, 200, {
            APIConnect: 'DONE',
            status: 'failed',
            errorReason: 'Transaction not found',
          });
        }
        const paid =
          Number(s.amount) -
          s.refunds.reduce((sum, r) => sum + Number(r.amount), 0);
        const want = Number(q.get('refund_amount'));
        if (!(want > 0) || want > paid + 0.001) {
          return send(res, 200, {
            APIConnect: 'DONE',
            status: 'failed',
            errorReason: 'Refund amount exceeds the transaction amount',
          });
        }
        const ref = `RF${randomBytes(4).toString('hex')}`;
        const status = state.refundProcessing ? 'processing' : 'success';
        s.refunds.push({ ref, amount: want.toFixed(2), status });
        return send(res, 200, {
          APIConnect: 'DONE',
          bank_tran_id: s.bank_tran_id,
          trans_id: s.val_id,
          refund_ref_id: ref,
          status,
          errorReason: '',
        });
      }
      const s = byTran.get(q.get('tran_id') ?? '');
      if (!s) {
        return send(res, 200, {
          APIConnect: 'DONE',
          no_of_trans_found: 0,
          element: [],
        });
      }
      return send(res, 200, {
        APIConnect: 'DONE',
        no_of_trans_found: 1,
        element: [
          {
            status: s.status === 'PENDING' ? 'PENDING' : s.status,
            tran_id: s.tran_id,
            val_id: s.val_id ?? '',
            amount: s.amount,
            bank_tran_id: s.bank_tran_id ?? '',
            currency: 'BDT',
          },
        ],
      });
    }

    // Test control
    if (path === '/__mock/complete' && req.method === 'POST') {
      const s = byTran.get(body.tran_id);
      if (!s) return send(res, 404, { error: 'unknown tran_id' });
      if (body.report_amount) s.report_amount = body.report_amount;
      await finish(
        s,
        (body.outcome as 'success' | 'fail' | 'cancel') ?? 'success',
      );
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/state') {
      return send(res, 200, {
        calls: state.calls,
        sessions: [...sessions.values()],
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  /** Settles a session on the gateway side and posts the IPN, without a browser (the customer closed the tab) */
  async function finish(s: Session, outcome: 'success' | 'fail' | 'cancel') {
    if (outcome === 'success') {
      s.status = 'VALID';
      s.val_id = randomBytes(10).toString('hex');
      s.bank_tran_id = `BNK${randomBytes(6).toString('hex').toUpperCase()}`;
      byVal.set(s.val_id, s);
    } else {
      s.status = outcome === 'fail' ? 'FAILED' : 'CANCELLED';
    }
    if (s.ipn_url && state.ipn !== 'off') await postIpn(s);
  }

  async function postIpn(s: Session) {
    await fetch(s.ipn_url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        status: s.status === 'PENDING' ? 'FAILED' : s.status,
        tran_id: s.tran_id,
        val_id: s.val_id ?? '',
        amount: s.amount,
        store_amount: s.amount,
        bank_tran_id: s.bank_tran_id ?? '',
        currency: 'BDT',
        verify_sign: 'mock-signature',
        verify_key: 'status,tran_id,val_id',
      }).toString(),
    }).catch(() => undefined);
  }

  async function complete(
    s: Session,
    outcome: 'success' | 'fail' | 'cancel',
    res: Parameters<typeof autoPost>[0],
  ) {
    if (outcome === 'success') {
      s.status = 'VALID';
      s.val_id = randomBytes(10).toString('hex');
      s.bank_tran_id = `BNK${randomBytes(6).toString('hex').toUpperCase()}`;
      byVal.set(s.val_id, s);
    } else {
      s.status = outcome === 'fail' ? 'FAILED' : 'CANCELLED';
    }
    if (state.ipn === 'before-return' && s.ipn_url) await postIpn(s);
    const target =
      outcome === 'success'
        ? s.success_url
        : outcome === 'fail'
          ? s.fail_url
          : s.cancel_url;
    autoPost(res, target, {
      status: s.status === 'VALID' ? 'VALID' : s.status,
      tran_id: s.tran_id,
      val_id: s.val_id ?? '',
      amount: s.amount,
      store_amount: s.amount,
      bank_tran_id: s.bank_tran_id ?? '',
      currency: 'BDT',
      verify_sign: 'mock-signature',
    });
    if (state.ipn === 'after-return' && s.ipn_url) {
      setTimeout(() => void postIpn(s), 200);
    }
  }

  return { ...instance, creds, state, sessions, byTran };
}
