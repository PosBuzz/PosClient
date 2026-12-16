import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PayResult from '@/app/(shop)/pay/result/[gateway]/[attempt]/page';
import { responseCache } from '@/lib/api';
import { apiPath, config, fakeFetch, json, resolved, type Call } from './fixtures';

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'demo.localhost:3003' }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); } }));

const result = (status: string, extra: object = {}) => ({ attempt_id: 'pa_x', order_number: 'W-1042', total: '1330.00', currency: 'BDT', status, message: null, can_retry: false, pay_again_blocked: false, ...extra });
let seen: Call[];
function serve(answer: () => Response) {
  seen = [];
  fakeFetch((call) => {
    const path = apiPath(call);
    if (path.startsWith('/resolve')) return json(200, resolved());
    if (path === '/config') return json(200, config);
    seen.push(call);
    return answer();
  });
}
const render = async (gateway: string, query: Record<string, string> = {}) =>
  renderToStaticMarkup(await PayResult({ params: Promise.resolve({ gateway, attempt: 'pa_x' }), searchParams: Promise.resolve(query) }));

beforeEach(() => responseCache.clear());

describe('payment result page', () => {
  it('[SF-PAY-030] asks the server about the attempt with only the known return fields, and says Paid', async () => {
    serve(() => json(200, result('PAID')));
    const html = await render('sslcommerz', { status: 'VALID', val_id: 'v1', tran_id: 'pa_x', evil: 'x' });
    expect(html).toContain('Payment received');
    expect(html).toContain('W-1042');
    expect(seen[0].body).toEqual({ gateway: 'sslcommerz', attempt: 'pa_x', params: { status: 'VALID', val_id: 'v1', tran_id: 'pa_x' } });
  });

  it('[SF-PAY-031] pending says it is being checked and offers to check again; failed and cancelled offer to pay again', async () => {
    serve(() => json(200, result('PENDING', { message: 'We have not received the payment yet.' })));
    const pending = await render('bkash');
    expect(pending).toContain('We are checking your payment');
    expect(pending).toContain('/pay/result/bkash/pa_x');
    // A payment page that died (bKash on a refresh) leaves the way to the order, where it can be paid again
    expect(pending).toContain('href="/track?order=W-1042"');
    serve(() => json(200, result('FAILED', { message: 'The payment did not go through.', can_retry: true })));
    const failed = await render('bkash');
    expect(failed).toContain('Payment Failed');
    expect(failed).toContain('Pay now');
    serve(() => json(200, result('CANCELLED', { message: 'You cancelled the payment.', can_retry: true })));
    expect(await render('sslcommerz')).toContain('Payment Cancelled');
  });

  it('[SF-PAY-045] while paying again is on hold neither a pending nor a failed result offers a way to pay again', async () => {
    serve(() => json(200, result('PENDING', { message: 'We are checking your payment with the gateway. Please do not pay again yet.', pay_again_blocked: true })));
    const pending = await render('bkash');
    expect(pending).toContain('We are checking your payment');
    expect(pending).toContain('Check again');
    expect(pending).not.toContain('pay again</a>');
    expect(pending).not.toContain('/track?order=');
    expect(pending).not.toContain('Pay now');
    serve(() => json(200, result('FAILED', { message: 'The payment did not go through.', pay_again_blocked: true })));
    const failed = await render('bkash');
    expect(failed).toContain('We are checking an earlier payment of this order. Please do not pay again yet.');
    expect(failed).not.toContain('Pay now');
    expect(failed).not.toContain('You can try paying again');
  });

  it('[SF-PAY-033] the result page asks the server for aamarPay, ShurjoPay, PortWallet and EPS returns, with their own known fields', async () => {
    for (const [gateway, query, params] of [
      ['aamarpay', { mer_txnid: 'pa_x', pay_status: 'Successful', secret: 'x' }, { mer_txnid: 'pa_x', pay_status: 'Successful' }],
      ['shurjopay', { order_id: 'NOK1' }, { order_id: 'NOK1' }],
      ['portwallet', { invoice_id: 'PW1', status: 'ACCEPTED' }, { invoice_id: 'PW1', status: 'ACCEPTED' }],
      ['eps', { MerchantTransactionId: 'pa_x', EPSTransactionId: 'E1', Status: 'Success', junk: '1' }, { MerchantTransactionId: 'pa_x', EPSTransactionId: 'E1', Status: 'Success' }],
    ] as const) {
      serve(() => json(200, result('PAID')));
      expect(await render(gateway, query)).toContain('Payment received');
      expect(seen[0].body).toEqual({ gateway, attempt: 'pa_x', params });
    }
  });

  it('[SF-PAY-052] the result page asks the server for a PayStation return with only its known fields, and says Paid', async () => {
    serve(() => json(200, result('PAID')));
    expect(await render('paystation', { status: 'success', invoice_number: 'pa_x', trx_id: 'PS1', password: 'x' })).toContain('Payment received');
    expect(seen[0].body).toEqual({ gateway: 'paystation', attempt: 'pa_x', params: { status: 'success', invoice_number: 'pa_x', trx_id: 'PS1' } });
  });

  it('[SF-PAY-032] an unknown payment, an unknown gateway and an API outage are plain sentences and never a paid page', async () => {
    serve(() => json(404, { message: 'We could not find that payment.' }));
    expect(await render('sslcommerz')).toContain('We could not find that payment.');
    expect(await render('nagad')).toContain('We could not find that payment.');
    fakeFetch((call) => {
      const path = apiPath(call);
      if (path.startsWith('/resolve')) return json(200, resolved());
      if (path === '/config') return json(200, config);
      throw new Error('down');
    });
    const down = await render('bkash');
    expect(down).toContain('We could not check the payment right now');
    expect(down).not.toContain('Payment received');
  });
});
