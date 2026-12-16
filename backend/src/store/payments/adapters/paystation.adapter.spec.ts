import { startPaystationMock } from '../../../../test/payment-mocks/paystation-mock';
import {
  Credentials,
  GatewayContext,
  GatewayError,
  GatewayHttp,
} from '../gateway-adapter';
import { FetchGatewayHttp } from '../gateway-http';
import { paystationAdapter } from './paystation.adapter';

/** Contract tests for the PayStation adapter against its mock (documented shapes only; not a real sandbox) */
const realHttp = new FetchGatewayHttp();
const sent: Parameters<GatewayHttp['request']>[0][] = [];
const http: GatewayHttp = {
  request(input) {
    sent.push(input);
    return realHttp.request(input);
  },
};

const customer = {
  name: 'Rina',
  phone: '01712345678',
  email: null,
  address: 'House 5',
  district: null,
};
const attemptId = (n: number) => `pa_${String(n).padStart(24, '0')}`;
const view = (id: string, amount = '1380.00') => ({
  id,
  amount,
  gatewayRef: null,
  gatewayTxnId: null,
});
const input = (id: string, amount = '1380.00') => ({
  attemptId: id,
  amount,
  returnUrl: `http://shop.localhost:3003/pay/return/paystation/${id}`,
  ipnUrl: 'http://127.0.0.1:1/ipn',
  customer,
  orderNumber: 'W-1001',
});
const complete = (
  origin: string,
  invoice_number: string,
  outcome = 'success',
  extra: Record<string, string> = {},
) =>
  fetch(`${origin}/__mock/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ invoice_number, outcome, ...extra }).toString(),
  });

describe('PayStation adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startPaystationMock>>;
  const creds = (): Credentials => ({ ...mock.creds });
  const ctx = (c: Credentials = creds()): GatewayContext => ({
    consumerId: 1,
    gateway: 'PAYSTATION',
    mode: 'SANDBOX',
    credentials: c,
    baseUrl: mock.origin,
    http,
    tokens: {
      token: () => Promise.reject(new Error('PayStation has no token')),
      invalidate: () => Promise.resolve(),
    },
  });
  beforeAll(async () => {
    mock = await startPaystationMock({ ipn: 'off' });
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(() => {
    mock.state.failNext = 0;
    sent.length = 0;
  });

  it('[BE-SPAY-500] paystationAdapter.testCredentials (happy-path) right keys connect, wrong keys say so in plain words without the gateway text', async () => {
    await expect(paystationAdapter.testCredentials(ctx())).resolves.toEqual({
      ok: true,
      message: 'Connected to PayStation.',
    });
    const bad = await paystationAdapter.testCredentials(
      ctx({ merchant_id: 'x', password: 'not-the-password' }),
    );
    expect(bad).toEqual({
      ok: false,
      message: 'Wrong merchant ID or password.',
    });
    expect(JSON.stringify(bad)).not.toContain('not-the-password');
    expect(JSON.stringify(bad)).not.toContain('Invalid merchant credentials');
  });

  it('[BE-SPAY-501] paystationAdapter.initiatePayment (happy-path) the documented form fields go out with our attempt id as the invoice and BDT; the hosted page comes back; below one taka is refused', async () => {
    const id = attemptId(1);
    const started = await paystationAdapter.initiatePayment(ctx(), input(id));
    expect(started.redirectUrl).toMatch(/\/checkout\/\d+[0-9a-f]*\/[0-9a-f]+$/);
    expect(started.gatewayRef).toBe(id);
    const call = sent.find((s) => s.url.endsWith('/initiate-payment'))!;
    expect(call.method).toBe('POST');
    expect(call.form).toMatchObject({
      merchantId: mock.creds.merchant_id,
      invoice_number: id,
      currency: 'BDT',
      payment_amount: '1380',
      pay_with_charge: '0',
      cust_name: 'Rina',
      cust_phone: '01712345678',
      callback_url: input(id).returnUrl,
    });
    expect(call.form?.cust_email).toBeTruthy();
    // a total with poisha keeps them
    await paystationAdapter.initiatePayment(
      ctx(),
      input(attemptId(2), '1380.50'),
    );
    expect(
      sent.filter((s) => s.url.endsWith('/initiate-payment'))[1].form
        ?.payment_amount,
    ).toBe('1380.50');
    await expect(
      paystationAdapter.initiatePayment(ctx(), input(attemptId(3), '0.50')),
    ).rejects.toBeInstanceOf(GatewayError);
    // a repeated invoice (1008) is a plain refusal, never the gateway's text
    await expect(
      paystationAdapter.initiatePayment(ctx(), input(id)),
    ).rejects.toThrow('PayStation did not accept the request.');
  });

  it('[BE-SPAY-502] paystationAdapter.verify (happy-path) a paid transaction verifies by our invoice with the merchant id in the header, the amount and the PayStation id; the stored answer holds no key or customer detail', async () => {
    const id = attemptId(4);
    await paystationAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id);
    sent.length = 0;
    const result = await paystationAdapter.verify(ctx(), view(id));
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^PS/);
    expect(sent[0].url).toMatch(/\/transaction-status$/);
    expect(sent[0].headers).toEqual({ merchantId: mock.creds.merchant_id });
    expect(sent[0].form).toEqual({ invoice_number: id });
    const stored = JSON.stringify(result.raw);
    for (const leak of [
      mock.creds.merchant_id,
      mock.creds.password,
      '01700000001',
    ]) {
      expect(stored).not.toContain(leak);
    }
  });

  it('[BE-SPAY-503] paystationAdapter.verify (failure) failed, cancelled, unfinished and unknown transactions are never reported as paid; a cancel the gateway does not record is provisional', async () => {
    const failed = attemptId(5);
    const cancelled = attemptId(6);
    const waiting = attemptId(7);
    for (const id of [failed, cancelled, waiting]) {
      await paystationAdapter.initiatePayment(ctx(), input(id));
    }
    await complete(mock.origin, failed, 'fail');
    await complete(mock.origin, cancelled, 'cancel');
    expect((await paystationAdapter.verify(ctx(), view(failed))).status).toBe(
      'FAILED',
    );
    expect(
      (await paystationAdapter.verify(ctx(), view(cancelled))).status,
    ).toBe('PENDING');
    expect(
      await paystationAdapter.verify(ctx(), view(cancelled), {
        status: 'CANCELLED',
      }),
    ).toMatchObject({ status: 'CANCELLED', provisional: true });
    // the gateway's own failure beats the browser's cancel
    expect(
      (
        await paystationAdapter.verify(ctx(), view(failed), {
          status: 'CANCELLED',
        })
      ).status,
    ).toBe('FAILED');
    // the browser's "success" never makes a payment
    expect(
      (
        await paystationAdapter.verify(ctx(), view(waiting), {
          status: 'PAID',
        })
      ).status,
    ).toBe('PENDING');
    const unknown = await paystationAdapter.verify(ctx(), view(attemptId(99)));
    expect(unknown).toMatchObject({ status: 'PENDING', matchesOrder: true });
    expect(unknown.amount).toBeUndefined();
  });

  it('[BE-SPAY-504] paystationAdapter.verify (failure) another amount is reported as that amount, an answer for another invoice does not match, and wrong keys never read as paid', async () => {
    const id = attemptId(8);
    await paystationAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id, 'success', { report_amount: '10.00' });
    const result = await paystationAdapter.verify(ctx(), view(id));
    expect(result).toMatchObject({ status: 'PAID', amount: '10.00' });
    const other = attemptId(9);
    await paystationAdapter.initiatePayment(ctx(), input(other));
    await complete(mock.origin, other, 'success', {
      report_invoice: attemptId(1234),
    });
    expect(
      (await paystationAdapter.verify(ctx(), view(other))).matchesOrder,
    ).toBe(false);
    const wrong = await paystationAdapter.verify(
      ctx({ merchant_id: 'other', password: 'nope' }),
      view(id),
    );
    expect(wrong.status).toBe('PENDING');
  });

  it('[BE-SPAY-505] paystationAdapter.verify (failure) a gateway that is down is a retryable plain error, not a payment result', async () => {
    mock.state.failNext = 1;
    const error = await paystationAdapter
      .verify(ctx(), view(attemptId(10)))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).retryable).toBe(true);
  });

  it('[BE-SPAY-506] paystationAdapter.handleCallback (happy-path) reads our invoice and the status word as a hint only (the return and the notice); there is no refund call and the notice address is given to support', () => {
    expect(
      paystationAdapter.handleCallback({
        invoice_number: 'pa_x',
        trx_id: 'PS1',
        status: 'success',
      }),
    ).toEqual({ tranId: 'pa_x', gatewayRef: undefined, hint: 'PAID' });
    expect(
      paystationAdapter.handleCallback({
        invoice_number: 'pa_x',
        trx_status: 'Success',
      }).hint,
    ).toBe('PAID');
    expect(paystationAdapter.handleCallback({ status: 'Failed' }).hint).toBe(
      'FAILED',
    );
    // the words seen on the real sandbox's return
    expect(
      paystationAdapter.handleCallback({ status: 'Successful' }).hint,
    ).toBe('PAID');
    expect(paystationAdapter.handleCallback({ status: 'Canceled' }).hint).toBe(
      'CANCELLED',
    );
    expect(paystationAdapter.handleCallback({ status: 'canceled' }).hint).toBe(
      'CANCELLED',
    );
    expect(
      paystationAdapter.handleCallback({ status: 'processing' }).hint,
    ).toBe('PENDING');
    expect(paystationAdapter.handleCallback({}).hint).toBe('PENDING');
    expect(paystationAdapter).not.toHaveProperty('refund');
    expect(paystationAdapter.webhookSetup).toBe('ask-support');
  });

  it('[BE-SPAY-507] paystationAdapter.verify (failure) a refunded payment is never paid and says so', async () => {
    const result = await (async () => {
      const refundHttp: GatewayHttp = {
        request: () =>
          Promise.resolve({
            status: 200,
            body: {
              status_code: '200',
              status: 'success',
              data: {
                invoice_number: attemptId(11),
                trx_status: 'refund',
                payment_amount: '1380.00',
              },
            },
          }),
      };
      return paystationAdapter.verify(
        { ...ctx(), http: refundHttp },
        view(attemptId(11)),
      );
    })();
    expect(result.status).toBe('PENDING');
    expect(result.amount).toBeUndefined();
    expect(result.message).toMatch(/refunded/);
  });

  it('[BE-SPAY-508] paystation.adapter.verify (happy-path) the words the real sandbox answered with: "cancelled" closes the attempt itself, "successful" pays, "processing" waits; its 1001 login refusal and 2001 not-found are never payments', async () => {
    const answer = (data: Record<string, unknown> | null, code = '200') =>
      ({
        request: () =>
          Promise.resolve({
            status: 200,
            body: data
              ? { status_code: code, status: 'success', data }
              : { status_code: code, status: 'failed', message: 'x' },
          }),
      }) as GatewayHttp;
    const id = attemptId(12);
    const row = (trx_status: string) => ({
      invoice_number: id,
      trx_status,
      trx_id: trx_status === 'successful' ? '7961600584786032104805' : '',
      request_amount: '1380.00',
      payment_amount: '1380.00',
      payment_method: 'CyberSource',
    });
    const check = (http: GatewayHttp) =>
      paystationAdapter.verify({ ...ctx(), http }, view(id));
    expect(await check(answer(row('cancelled')))).toMatchObject({
      status: 'CANCELLED',
    });
    expect((await check(answer(row('cancelled')))).provisional).toBeUndefined();
    expect(await check(answer(row('successful')))).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      gatewayTxnId: '7961600584786032104805',
    });
    expect((await check(answer(row('processing')))).status).toBe('PENDING');
    expect((await check(answer(null, '1001'))).status).toBe('PENDING');
    expect((await check(answer(null, '2001'))).status).toBe('PENDING');
  });
});
