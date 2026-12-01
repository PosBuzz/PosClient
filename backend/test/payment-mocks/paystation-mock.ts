import { randomBytes } from 'node:crypto';
import { escapeHtml, html, listen, send, asText } from './http-util';

/**
 * A stand-in for PayStation (docs/SYSTEM.md D-103): `POST /initiate-payment` (form fields, answers `payment_url`),
 * a hosted page, the browser's GET back to `callback_url` with `status`, `invoice_number` and `trx_id` added, an optional
 * IPN (JSON, successful payments only) and `POST /transaction-status` (the merchant id in a header, `invoice_number` in the
 * form). Field names and answers are those of PayStation's official documentation and its official WooCommerce plugin. What
 * the documentation does not say is a mock decision, marked "assumed" below, and is checked at the live pilot: this is a
 * mock, not a recording of a real sandbox.
 */
export interface PaystationMockOptions {
  port?: number;
  merchantId?: string;
  password?: string;
  ipn?: 'off' | 'before-return' | 'after-return';
}

interface Payment {
  invoice: string;
  checkout: string;
  amount: string;
  callback: string;
  status: 'processing' | 'Success' | 'Failed';
  /** What the browser is told on its way back (assumed words: the plugin shows `canceled`) */
  returned: 'success' | 'failed' | 'canceled';
  trxId: string;
  /** What the status API reports as `payment_amount` (a tampered or mismatching payment) */
  reportAmount?: string;
  /** An answer naming another invoice than the one asked about */
  reportInvoice?: string;
}

export async function startPaystationMock(options: PaystationMockOptions = {}) {
  const creds = {
    merchant_id: options.merchantId ?? '900-mockpaystation',
    password: options.password ?? 'mock-paystation-password',
  };
  const payments = new Map<string, Payment>();
  const byCheckout = new Map<string, Payment>();
  const ipnTargets = new Map<string, string>();
  const state = {
    ipn: options.ipn ?? 'before-return',
    calls: [] as string[],
    failNext: 0,
  };

  const instance = await listen(async (req, res, { url, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);

    if (path === '/initiate-payment' && req.method === 'POST') {
      if (
        body.merchantId !== creds.merchant_id ||
        body.password !== creds.password
      ) {
        // Assumed: a wrong login is a failed answer; the documented codes are 200, 1008 and 2001
        return send(res, 200, {
          status_code: '2001',
          status: 'failed',
          message: 'Invalid merchant credentials.',
        });
      }
      const invoice = asText(body.invoice_number);
      const amount = Number(body.payment_amount);
      if (!invoice || !(amount > 0) || !body.callback_url || !body.cust_phone) {
        return send(res, 200, {
          status_code: '1000',
          status: 'failed',
          message: 'Required fields are missing.',
        });
      }
      if (payments.has(invoice)) {
        return send(res, 200, {
          status_code: '1008',
          status: 'failed',
          message: 'Duplicate invoice number.',
        });
      }
      const checkout = `${Date.now()}${randomBytes(4).toString('hex')}/${randomBytes(12).toString('hex')}`;
      const payment: Payment = {
        invoice,
        checkout,
        amount: amount.toFixed(2),
        callback: asText(body.callback_url),
        status: 'processing',
        returned: 'failed',
        trxId: '',
      };
      payments.set(invoice, payment);
      byCheckout.set(checkout, payment);
      return send(res, 200, {
        status_code: '200',
        status: 'success',
        message: 'Payment Link Created Successfully.',
        payment_amount: String(amount),
        invoice_number: invoice,
        payment_url: `${instance.origin}/checkout/${checkout}`,
      });
    }

    const page = /^\/checkout\/(.+)$/.exec(path);
    if (page && req.method === 'GET') {
      const p = byCheckout.get(page[1]);
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      return html(
        res,
        `<h1>PayStation (mock)</h1><p>Pay <b>৳${escapeHtml(p.amount)}</b>. Invoice <code>${escapeHtml(p.invoice)}</code></p>
         <form method="post" action="/done/${escapeHtml(page[1])}"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/done\/(.+)$/.exec(path);
    if (done && req.method === 'POST') {
      const p = byCheckout.get(done[1]);
      if (!p) return send(res, 404, 'No such payment', 'text/plain');
      settle(p, body.outcome as 'success' | 'fail' | 'cancel');
      if (state.ipn === 'before-return') await postIpn(p);
      res.writeHead(302, { location: returnAddress(p) });
      res.end();
      if (state.ipn === 'after-return') setTimeout(() => void postIpn(p), 200);
      return;
    }

    if (path === '/transaction-status' && req.method === 'POST') {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      if (req.headers.merchantid !== creds.merchant_id) {
        return send(res, 200, {
          status_code: '2001',
          status: 'failed',
          message: 'Invalid Token.',
        });
      }
      const p = payments.get(body.invoice_number ?? '');
      if (!p) {
        return send(res, 200, {
          status_code: '2001',
          status: 'failed',
          message: 'Transaction not found in system',
        });
      }
      return send(res, 200, {
        status_code: '200',
        status: 'success',
        message: 'Transaction found',
        data: {
          invoice_number: p.reportInvoice ?? p.invoice,
          trx_status: p.status,
          trx_id: p.trxId,
          payment_amount: p.reportAmount ?? p.amount,
          order_date_time: '2026-12-05 10:25:30',
          payer_mobile_no: p.status === 'Success' ? '01700000001' : '',
          payment_method: p.status === 'Success' ? 'bKash' : '',
          reference: 'Order',
          checkout_items: '',
        },
      });
    }

    if (path === '/__mock/complete' && req.method === 'POST') {
      const p = payments.get(body.invoice_number);
      if (!p) return send(res, 404, { error: 'unknown invoice' });
      if (body.report_amount) p.reportAmount = body.report_amount;
      if (body.report_invoice) p.reportInvoice = body.report_invoice;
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
      p.status = 'Success';
      p.returned = 'success';
      p.trxId = `PS${randomBytes(5).toString('hex').toUpperCase()}`;
    } else if (outcome === 'fail') {
      p.status = 'Failed';
      p.returned = 'failed';
    } else {
      // Assumed: a cancelled checkout still reads unpaid ("processing") on the status API
      p.status = 'processing';
      p.returned = 'canceled';
    }
  }

  /** The shop's callback address with `status`, `invoice_number` and `trx_id` added, as the official plugin reads them */
  function returnAddress(p: Payment): string {
    const target = new URL(p.callback);
    target.searchParams.set('status', p.returned);
    target.searchParams.set('invoice_number', p.invoice);
    target.searchParams.set('trx_id', p.trxId);
    return target.toString();
  }

  /** The IPN address is given to PayStation support for the merchant, so the mock posts to the one a test registers */
  async function postIpn(p: Payment) {
    const target = ipnTargets.get('default');
    // Only successful payments are announced
    if (!target || p.status !== 'Success') return;
    await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        invoice_number: p.invoice,
        trx_status: 'Success',
        trx_id: p.trxId,
        trx_amount: Number(p.reportAmount ?? p.amount),
        order_date_time: '2026-12-05 10:25:30',
        payment_method: 'bKash',
        reference: 'bKash',
      }),
    }).catch(() => undefined);
  }

  return { ...instance, creds, state, payments, ipnTargets };
}
