import { createHash, randomBytes } from 'node:crypto';
import { escapeHtml, html, listen, send, asText } from './http-util';

/**
 * A stand-in for PortWallet / PortPos (PLAN 27.2): time-signed calls (the mock checks them against its own clock, which a
 * test can move), invoice creation, the hosted page, retrieve invoice, asynchronous refunds, and an IPN that names only the
 * invoice. Field names follow the public docs; this is a mock, not a recording.
 */
export interface PortwalletMockOptions {
  port?: number;
  app_key?: string;
  secret_key?: string;
  ipn?: 'off' | 'before-return' | 'after-return';
}

interface Invoice {
  invoice_id: string;
  reference: string;
  amount: string;
  redirect_url: string;
  ipn_url: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  transaction_id?: string;
  refunds: Array<{ id: string; amount: string }>;
  report_amount?: string;
  /** Leave our reference out of the retrieve answer, as a gateway that does not echo it would */
  hide_reference?: boolean;
}

const TOLERANCE_SECONDS = 300;

export async function startPortwalletMock(options: PortwalletMockOptions = {}) {
  const creds = {
    app_key: options.app_key ?? 'pwtestappkey',
    secret_key: options.secret_key ?? 'pwtestsecret',
  };
  const invoices = new Map<string, Invoice>();
  const byReference = new Map<string, Invoice>();
  const clock = { offset: 0 };
  const state = {
    ipn: options.ipn ?? 'before-return',
    calls: [] as string[],
    failNext: 0,
    /** The next refund answers with the invoice's last refund again instead of making one */
    replayRefund: false,
  };
  const now = () => Math.floor((Date.now() + clock.offset) / 1000);

  const authOk = (header: string | undefined) => {
    const m = /^Bearer (.+)$/.exec(header ?? '');
    if (!m) return false;
    const [key, digest] = Buffer.from(m[1], 'base64').toString().split(':');
    if (key !== creds.app_key) return false;
    for (let d = -TOLERANCE_SECONDS; d <= TOLERANCE_SECONDS; d++) {
      if (
        createHash('md5')
          .update(`${creds.secret_key}${now() + d}`)
          .digest('hex') === digest
      ) {
        return true;
      }
    }
    return false;
  };

  const instance = await listen(async (req, res, { url, json, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);

    if (path.startsWith('/invoice')) {
      if (!authOk(req.headers.authorization)) {
        return send(res, 401, {
          result: 'error',
          code: 401,
          error: { explanation: 'Unauthorized' },
        });
      }
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
    }

    if (path === '/invoice' && req.method === 'POST') {
      const order = (json.order ?? {}) as Record<string, unknown>;
      const amount = Number(order.amount);
      const reference = asText(order.reference);
      if (!(amount > 0) || !reference || byReference.has(reference)) {
        return send(res, 400, {
          result: 'error',
          code: 400,
          error: { explanation: 'Invalid order' },
        });
      }
      const id = `PW${randomBytes(8).toString('hex').toUpperCase()}`;
      const inv: Invoice = {
        invoice_id: id,
        reference,
        amount: amount.toFixed(2),
        redirect_url: asText(order.redirect_url),
        ipn_url: asText(order.ipn_url),
        status: 'PENDING',
        refunds: [],
      };
      invoices.set(id, inv);
      byReference.set(reference, inv);
      return send(res, 200, {
        result: 'success',
        code: 200,
        data: {
          invoice_id: id,
          action: { method: 'GET', url: `${instance.origin}/pay/${id}` },
          order: { amount: Number(inv.amount), currency: 'BDT', reference },
        },
      });
    }

    const retrieve = /^\/invoice\/([A-Z0-9]+)$/.exec(path);
    if (retrieve && req.method === 'GET') {
      const inv = invoices.get(retrieve[1]);
      if (!inv) return send(res, 404, { result: 'error', code: 404 });
      return send(res, 200, {
        result: 'success',
        code: 200,
        data: {
          invoice_id: inv.invoice_id,
          status: inv.status,
          transaction_id: inv.transaction_id ?? null,
          order: {
            amount: Number(inv.report_amount ?? inv.amount),
            currency: 'BDT',
            ...(inv.hide_reference ? {} : { reference: inv.reference }),
          },
          customer: {
            name: 'Rina Akter',
            phone: '01712345678',
            email: 'rina@example.com',
          },
        },
      });
    }

    const refund = /^\/invoice\/refund\/([A-Z0-9]+)$/.exec(path);
    if (refund && req.method === 'POST') {
      const inv = invoices.get(refund[1]);
      const last = inv?.refunds.at(-1);
      if (state.replayRefund && last) {
        state.replayRefund = false;
        return send(res, 200, {
          result: 'success',
          code: 200,
          data: { refund_id: last.id, status: 'PENDING' },
        });
      }
      const r = (json.refund ?? {}) as Record<string, unknown>;
      const want = Number(r.amount);
      const left = inv
        ? Number(inv.amount) -
          inv.refunds.reduce((s, x) => s + Number(x.amount), 0)
        : 0;
      if (
        !inv ||
        inv.status !== 'ACCEPTED' ||
        !(want > 0) ||
        want > left + 0.001 ||
        inv.refunds.length >= 5
      ) {
        return send(res, 400, { result: 'error', code: 400 });
      }
      const id = `RF${randomBytes(4).toString('hex')}`;
      inv.refunds.push({ id, amount: want.toFixed(2) });
      return send(res, 200, {
        result: 'success',
        code: 200,
        data: { refund_id: id, status: 'PENDING' },
      });
    }

    const page = /^\/pay\/([A-Z0-9]+)$/.exec(path);
    if (page && req.method === 'GET') {
      const inv = invoices.get(page[1]);
      if (!inv) return send(res, 404, 'No such invoice', 'text/plain');
      return html(
        res,
        `<h1>PortWallet (mock)</h1><p>Pay <b>৳${escapeHtml(inv.amount)}</b>. Invoice <code>${escapeHtml(inv.invoice_id)}</code></p>
         <form method="post" action="/pay/${inv.invoice_id}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/pay\/([A-Z0-9]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const inv = invoices.get(done[1]);
      if (!inv) return send(res, 404, 'No such invoice', 'text/plain');
      settle(inv, body.outcome as 'success' | 'fail' | 'cancel');
      if (state.ipn === 'before-return') await postIpn(inv);
      const target = new URL(inv.redirect_url);
      target.searchParams.set('invoice_id', inv.invoice_id);
      target.searchParams.set('status', inv.status);
      res.writeHead(302, { location: target.toString() });
      res.end();
      if (state.ipn === 'after-return') {
        setTimeout(() => void postIpn(inv), 200);
      }
      return;
    }

    if (path === '/__mock/clock' && req.method === 'POST') {
      clock.offset = Number(json.offset_seconds ?? 0) * 1000;
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/complete' && req.method === 'POST') {
      const inv = byReference.get(body.tran_id);
      if (!inv) return send(res, 404, { error: 'unknown reference' });
      if (body.report_amount) inv.report_amount = body.report_amount;
      if (body.hide_reference) inv.hide_reference = true;
      settle(inv, (body.outcome as 'success' | 'fail' | 'cancel') ?? 'success');
      if (state.ipn !== 'off') await postIpn(inv);
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/state') {
      return send(res, 200, {
        calls: state.calls,
        invoices: [...invoices.values()],
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  function settle(inv: Invoice, outcome: 'success' | 'fail' | 'cancel') {
    if (outcome === 'success') {
      inv.status = 'ACCEPTED';
      inv.transaction_id = `PWT${randomBytes(5).toString('hex').toUpperCase()}`;
    } else {
      inv.status = outcome === 'fail' ? 'REJECTED' : 'CANCELLED';
    }
  }

  /** The IPN as documented: the invoice, the amount, the status and our reference */
  async function postIpn(inv: Invoice) {
    if (!inv.ipn_url) return;
    await fetch(inv.ipn_url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        invoice: inv.invoice_id,
        amount: inv.amount,
        status: inv.status,
        reference: inv.reference,
      }).toString(),
    }).catch(() => undefined);
  }

  return { ...instance, creds, state, invoices, byReference, clock };
}
