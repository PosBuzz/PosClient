import { randomBytes } from 'node:crypto';
import { escapeHtml, html, listen, send, asText } from './http-util';

/**
 * A stand-in for ShurjoPay (PLAN 27.2): get_token, secret-pay, the hosted page that sends the browser back with only
 * `?order_id=<sp order>`, and the verification API (a list). ShurjoPay has no IPN, so none is sent. Tokens can be made to end
 * early (HTTP 401) and are counted. Field names follow the public docs; this is a mock, not a recording.
 */
export interface ShurjopayMockOptions {
  port?: number;
  username?: string;
  password?: string;
  prefix?: string;
}

interface Order {
  sp_order_id: string;
  customer_order_id: string;
  amount: string;
  return_url: string;
  cancel_url: string;
  status: 'Initiated' | 'Completed' | 'Failed' | 'Canceled';
  bank_trx_id?: string;
  /** What verification reports as `payable_amount` (a tampered or mismatching payment) */
  report_amount?: string;
}

export async function startShurjopayMock(options: ShurjopayMockOptions = {}) {
  const creds = {
    username: options.username ?? 'sp_mock',
    password: options.password ?? 'pyaabhmf',
    prefix: options.prefix ?? 'NOK',
  };
  const orders = new Map<string, Order>();
  const byCustomer = new Map<string, Order>();
  const tokens = new Set<string>();
  const state = {
    calls: [] as string[],
    tokenCalls: 0,
    failNext: 0,
    expireOnNextCall: false,
  };

  const instance = await listen(async (req, res, { url, json, body }) => {
    const path = url.pathname;
    state.calls.push(`${req.method} ${path}`);

    if (path === '/get_token' && req.method === 'POST') {
      state.tokenCalls++;
      if (
        json.username !== creds.username ||
        json.password !== creds.password
      ) {
        return send(res, 200, {
          sp_code: '1064',
          message: 'Unauthorized',
        });
      }
      const token = randomBytes(16).toString('hex');
      tokens.add(token);
      return send(res, 200, {
        token,
        store_id: 1,
        execute_url: `${instance.origin}/secret-pay`,
        token_type: 'Bearer',
        sp_code: '200',
        message: 'Ok',
        token_create_time: new Date().toISOString(),
        expires_in: 900,
      });
    }

    const bearer = /^Bearer (.+)$/.exec(
      String(req.headers.authorization ?? ''),
    );
    // Real sandbox: an expired or wrong token is HTTP 200 with sp_code 1064, not a 401
    const unauthorised = (r: typeof res) =>
      send(r, 200, { sp_code: '1064', message: 'Unauthorized' });
    const authed = () => {
      if (state.expireOnNextCall) {
        state.expireOnNextCall = false;
        tokens.clear();
      }
      return !!bearer && tokens.has(bearer[1]);
    };

    if (path === '/secret-pay' && req.method === 'POST') {
      if (!authed()) return unauthorised(res);
      if (json.prefix !== creds.prefix) {
        return send(res, 200, { sp_code: '1011', message: 'Invalid prefix' });
      }
      const amount = Number(json.amount);
      const customer = asText(json.order_id);
      // A repeated order id is accepted and opens another session (as the real sandbox does)
      if (!(amount > 0) || !customer) {
        return send(res, 200, { sp_code: '1011', message: 'Invalid request' });
      }
      const sp = `${creds.prefix}${randomBytes(8).toString('hex')}`;
      const order: Order = {
        sp_order_id: sp,
        customer_order_id: customer,
        amount: amount.toFixed(2),
        return_url: asText(json.return_url),
        cancel_url: asText(json.cancel_url),
        status: 'Initiated',
      };
      orders.set(sp, order);
      byCustomer.set(customer, order);
      return send(res, 200, {
        checkout_url: `${instance.origin}/checkout/${sp}`,
        amount: Number(order.amount),
        currency: 'BDT',
        sp_order_id: sp,
        customer_order_id: customer,
        customer_name: json.customer_name,
        customer_address: json.customer_address,
        customer_phone: json.customer_phone,
        customer_city: json.customer_city,
        customer_email: json.customer_email,
        client_ip: json.client_ip,
        transaction_status: 'Initiated',
        status: 'Initiated',
      });
    }

    const page = /^\/checkout\/([A-Za-z0-9]+)$/.exec(path);
    if (page && req.method === 'GET') {
      const o = orders.get(page[1]);
      if (!o) return send(res, 404, 'No such order', 'text/plain');
      return html(
        res,
        `<h1>ShurjoPay (mock)</h1><p>Pay <b>৳${escapeHtml(o.amount)}</b>. Order <code>${escapeHtml(o.customer_order_id)}</code></p>
         <form method="post" action="/checkout/${o.sp_order_id}/done"><p><button name="outcome" value="success" style="font-size:1.1rem;padding:.6rem 1rem">Pay now</button>
         <button name="outcome" value="fail">Fail</button> <button name="outcome" value="cancel">Cancel</button></p></form>`,
      );
    }
    const done = /^\/checkout\/([A-Za-z0-9]+)\/done$/.exec(path);
    if (done && req.method === 'POST') {
      const o = orders.get(done[1]);
      if (!o) return send(res, 404, 'No such order', 'text/plain');
      settle(o, body.outcome as 'success' | 'fail' | 'cancel');
      // Success, failure and cancel all come back carrying only the order id
      const target = new URL(
        o.status === 'Canceled' ? o.cancel_url : o.return_url,
      );
      target.searchParams.set('order_id', o.sp_order_id);
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }

    if (path === '/verification' && req.method === 'POST') {
      if (state.failNext > 0) {
        state.failNext--;
        return send(res, 503, { error: 'down' });
      }
      if (!authed()) return unauthorised(res);
      const o = orders.get(asText(json.order_id));
      if (!o) {
        // Real sandbox: a list holding one record with only the code and a message
        return send(res, 200, [
          { sp_code: '1011', message: 'Please check your order id' },
        ]);
      }
      const code =
        o.status === 'Completed'
          ? '1000'
          : o.status === 'Failed'
            ? '1001'
            : o.status === 'Canceled'
              ? '1061'
              : '1068';
      const word =
        o.status === 'Completed'
          ? 'Success'
          : o.status === 'Canceled'
            ? 'Cancel'
            : o.status;
      return send(res, 200, [
        {
          id: 1,
          order_id: o.sp_order_id,
          currency: 'BDT',
          amount: `${o.amount}00`,
          payable_amount: `${o.report_amount ?? o.amount}00`,
          recived_amount: o.status === 'Completed' ? `${o.amount}00` : null,
          is_verify: o.status === 'Completed' ? 1 : 0,
          card_number: '4111XXXXXXXX1111',
          phone_no: '01712345678',
          bank_trx_id: o.bank_trx_id ?? null,
          invoice_no: o.status === 'Initiated' ? null : o.sp_order_id,
          bank_status: o.status === 'Initiated' ? null : word,
          customer_order_id: o.customer_order_id,
          sp_code: code,
          sp_massage: o.status === 'Initiated' ? 'initiated' : word,
          sp_message: o.status === 'Initiated' ? 'initiated' : word,
          name: 'Rina Akter',
          email: 'rina@example.com',
          address: 'House 5',
          city: 'Dhaka',
          transaction_status:
            o.status === 'Initiated'
              ? null
              : o.status === 'Completed'
                ? 'Success'
                : o.status,
          method: o.status === 'Initiated' ? null : 'Ebl Visa',
          date_time: o.status === 'Initiated' ? null : '2026-12-01 19:31:08',
        },
      ]);
    }

    if (path === '/__mock/complete' && req.method === 'POST') {
      const o = byCustomer.get(body.tran_id);
      if (!o) return send(res, 404, { error: 'unknown order' });
      if (body.report_amount) o.report_amount = body.report_amount;
      settle(o, (body.outcome as 'success' | 'fail' | 'cancel') ?? 'success');
      return send(res, 200, { ok: true });
    }
    if (path === '/__mock/state') {
      return send(res, 200, {
        calls: state.calls,
        orders: [...orders.values()],
        tokenCalls: state.tokenCalls,
      });
    }
    send(res, 404, { error: 'not found' });
  }, options.port);

  function settle(o: Order, outcome: 'success' | 'fail' | 'cancel') {
    if (outcome === 'success') {
      o.status = 'Completed';
      o.bank_trx_id = `SP${randomBytes(5).toString('hex').toUpperCase()}`;
    } else {
      o.status = outcome === 'fail' ? 'Failed' : 'Canceled';
    }
  }

  return { ...instance, creds, state, orders, byCustomer, tokens };
}
