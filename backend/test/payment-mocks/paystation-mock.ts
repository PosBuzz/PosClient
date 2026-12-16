import { randomBytes } from 'node:crypto';
import { escapeHtml, html, listen, send, asText } from './http-util';

/**
 * A stand-in for PayStation (docs/SYSTEM.md D-103): `POST /initiate-payment` (form fields, answers `payment_url`),
 * a hosted page, the browser's GET back to `callback_url` with `status`, `invoice_number` and `trx_id` added, an optional
 * IPN (JSON, successful payments only) and `POST /transaction-status` (the merchant id in a header, `invoice_number` in the
 * form). Shapes were observed on the real sandbox (sandbox.paystation.com.bd, 2026-12-02, D-103): `status_code` "1001"
 * "Invalid Credential." for a wrong login, 1008 for a repeated invoice, 2001 "Transaction not found in system" for an unknown
 * invoice or merchant id, `trx_status` "processing" / "successful" / "cancelled", the browser's return `status=Successful` or
 * `status=Canceled` with `invoice_number` and `trx_id`, and a cancel from the card page that the status API still reads as
 * "processing". Not observed (a mock decision, marked "unobserved"): the words of a failed payment and the IPN, which the
 * sandbox cannot send to a local address.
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
  status: 'processing' | 'successful' | 'failed' | 'cancelled';
  /** What the browser is told on its way back (observed: Successful, Canceled; Failed is unobserved) */
  returned: 'Successful' | 'Failed' | 'Canceled';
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
        return send(res, 200, {
          status_code: '1001',
          status: 'failed',
          message: 'Invalid Credential.',
        });
      }
      const invoice = asText(body.invoice_number);
      const amount = Number(body.payment_amount);
      // The real sandbox does not insist on the customer fields; it takes any amount, decimals included
      if (!invoice || !body.callback_url) {
        return send(res, 200, {
          status_code: '1000',
          status: 'failed',
          message: 'Required fields are missing (unobserved).',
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
        returned: 'Failed',
        trxId: '',
      };
      payments.set(invoice, payment);
      byCheckout.set(checkout, payment);
      return send(res, 200, {
        status_code: '200',
        status: 'success',
        message: 'Payment Link Created Successfully.',
        payment_amount: asText(body.payment_amount),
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
      const p =
        req.headers.merchantid === creds.merchant_id
          ? payments.get(body.invoice_number ?? '')
          : undefined;
      // Observed: an unknown invoice and a wrong merchant id read the same way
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
          request_amount: p.amount,
          payment_amount: p.reportAmount ?? p.amount,
          order_date_time: '2026-12-05 10:25:30',
          payer_mobile_no: p.status === 'successful' ? '01700000001' : '',
          payment_method: p.status === 'successful' ? 'CyberSource' : '',
          reference: null,
          checkout_items: null,
          opt_a: null,
          opt_b: null,
          opt_c: null,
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
      p.status = 'successful';
      p.returned = 'Successful';
      p.trxId = `PS${randomBytes(5).toString('hex').toUpperCase()}`;
    } else if (outcome === 'fail') {
      p.status = 'failed';
      p.returned = 'Failed';
    } else {
      // Observed on the card page: the return says Canceled, the status API still reads "processing" and the page opens again
      p.status = 'processing';
      p.returned = 'Canceled';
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
    if (!target || p.status !== 'successful') return;
    await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        invoice_number: p.invoice,
        trx_status: 'Success', // as documented; the real notice could not be received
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
