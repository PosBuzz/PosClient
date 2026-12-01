import { startBkashMock } from '../../../../test/payment-mocks/bkash-mock';
import { startSslcommerzMock } from '../../../../test/payment-mocks/sslcommerz-mock';
import {
  Credentials,
  GatewayContext,
  GatewayError,
  TokenSource,
} from '../gateway-adapter';
import { FetchGatewayHttp } from '../gateway-http';
import { bkashAdapter } from './bkash.adapter';
import { sslcommerzAdapter } from './sslcommerz.adapter';

/** Contract tests: each adapter against the mock of its gateway (and, when credentials exist, against the sandbox with the same file) */
const http = new FetchGatewayHttp();

function memoryTokens(): TokenSource & { calls: number } {
  let cached: { token: string; refresh: string | null; until: number } | null =
    null;
  const source = {
    calls: 0,
    async token(request: Parameters<TokenSource['token']>[0]) {
      if (cached && cached.until > Date.now() + 60_000) return cached.token;
      source.calls++;
      const next = await request(
        cached?.refresh ? 'refresh' : 'grant',
        cached?.refresh ?? null,
      );
      cached = {
        token: next.token,
        refresh: next.refresh,
        until: Date.now() + next.expiresInSeconds * 1000,
      };
      return next.token;
    },
    async invalidate() {
      cached = null;
    },
  };
  return source;
}

const ctxOf = (
  gateway: 'SSLCOMMERZ' | 'BKASH',
  baseUrl: string,
  credentials: Credentials,
  tokens?: TokenSource,
): GatewayContext => ({
  consumerId: 1,
  gateway,
  mode: 'SANDBOX',
  credentials,
  baseUrl,
  http,
  tokens: tokens ?? memoryTokens(),
});

const customer = {
  name: 'Rina',
  phone: '01712345678',
  email: null,
  address: 'House 5',
  district: null,
};
const attemptId = (n: number) => `pa_${String(n).padStart(24, '0')}`;
const view = (
  id: string,
  amount = '1380.00',
  gatewayRef: string | null = null,
  gatewayTxnId: string | null = null,
) => ({ id, amount, gatewayRef, gatewayTxnId });

describe('SSLCommerz adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startSslcommerzMock>>;
  const creds = () => ({
    store_id: mock.creds.store_id,
    store_passwd: mock.creds.store_passwd,
  });
  const ctx = (credentials: Credentials = creds()) =>
    ctxOf('SSLCOMMERZ', mock.origin, credentials);
  const start = async (id: string, amount = '1380.00') =>
    sslcommerzAdapter.initiatePayment(ctx(), {
      attemptId: id,
      amount,
      returnUrl: 'http://shop.localhost:3003/pay/return/sslcommerz/' + id,
      ipnUrl: 'http://127.0.0.1:1/ipn',
      customer,
      orderNumber: 'W-1001',
    });
  const settle = (
    id: string,
    outcome: 'success' | 'fail' | 'cancel',
    over: Record<string, string> = {},
  ) =>
    fetch(`${mock.origin}/__mock/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tran_id: id, outcome, ...over }).toString(),
    });

  beforeEach(async () => {
    mock = await startSslcommerzMock({ ipn: 'off' });
  });
  afterEach(() => mock.close());

  it('[BE-SPAY-010] sslcommerzAdapter.testCredentials (happy-path) right keys connect, wrong keys say so in plain words', async () => {
    expect(await sslcommerzAdapter.testCredentials(ctx())).toEqual({
      ok: true,
      message: 'Connected to SSLCommerz.',
    });
    expect(
      await sslcommerzAdapter.testCredentials(
        ctx({ store_id: 'nope', store_passwd: 'nope' }),
      ),
    ).toEqual({
      ok: false,
      message: 'Wrong store ID or password.',
    });
  });

  it('[BE-SPAY-011] sslcommerzAdapter.initiatePayment (happy-path) a session gives the hosted page and a session key; amounts outside 10 to 500,000 are refused before any call', async () => {
    const started = await start(attemptId(1));
    expect(started.redirectUrl).toMatch(/\/pay\/[A-F0-9]+$/);
    expect(started.gatewayRef).toMatch(/^[A-F0-9]+$/);
    const callsBefore = mock.state.calls.length;
    await expect(start(attemptId(2), '9.99')).rejects.toThrow(
      'SSLCommerz takes orders from ৳10 to ৳500,000',
    );
    await expect(start(attemptId(3), '500000.01')).rejects.toThrow(
      GatewayError,
    );
    expect(mock.state.calls.length).toBe(callsBefore);
    // The gateway's own refusal (a repeated transaction id) is reported without its words
    await expect(start(attemptId(1))).rejects.toThrow(
      'SSLCommerz did not accept the request.',
    );
  });

  it('[BE-SPAY-012] sslcommerzAdapter.verify (happy-path) a paid session verifies with the amount, our transaction id and the bank id', async () => {
    const id = attemptId(4);
    await start(id);
    await settle(id, 'success');
    // By our own transaction id, as the reconcile job does when the browser never came back
    const closedBrowser = await sslcommerzAdapter.verify(ctx(), view(id));
    expect(closedBrowser).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(closedBrowser.gatewayTxnId).toMatch(/^BNK/);
    // By the val_id the return carried; asking twice gives the same answer (VALID, then VALIDATED)
    const valId = closedBrowser.gatewayRef!;
    const first = await sslcommerzAdapter.verify(ctx(), view(id), {
      status: 'PAID',
      gatewayRef: valId,
    });
    const second = await sslcommerzAdapter.verify(ctx(), view(id), {
      status: 'PAID',
      gatewayRef: valId,
    });
    expect(first.status).toBe('PAID');
    expect(second).toMatchObject({ status: 'PAID', amount: '1380.00' });
  });

  it('[BE-SPAY-013] sslcommerzAdapter.verify (failure) a failed, cancelled or not yet finished session is never reported as paid', async () => {
    const failed = attemptId(5);
    const cancelled = attemptId(6);
    const waiting = attemptId(7);
    for (const id of [failed, cancelled, waiting]) await start(id);
    await settle(failed, 'fail');
    await settle(cancelled, 'cancel');
    expect((await sslcommerzAdapter.verify(ctx(), view(failed))).status).toBe(
      'FAILED',
    );
    expect(
      (await sslcommerzAdapter.verify(ctx(), view(cancelled))).status,
    ).toBe('CANCELLED');
    expect((await sslcommerzAdapter.verify(ctx(), view(waiting))).status).toBe(
      'PENDING',
    );
    expect(
      (await sslcommerzAdapter.verify(ctx(), view(attemptId(99)))).status,
    ).toBe('PENDING');
  });

  it('[BE-SPAY-014] sslcommerzAdapter.verify (failure) a payment for another transaction or another amount is reported as such, never accepted silently', async () => {
    const id = attemptId(8);
    await start(id);
    await settle(id, 'success', { report_amount: '10.00' });
    const result = await sslcommerzAdapter.verify(ctx(), view(id));
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '10.00',
      matchesOrder: true,
    });
    // A val_id of someone else's payment names another tran_id
    const other = attemptId(9);
    await start(other);
    await settle(other, 'success');
    const theirs = await sslcommerzAdapter.verify(ctx(), view(other));
    const crossed = await sslcommerzAdapter.verify(ctx(), view(id), {
      status: 'PAID',
      gatewayRef: theirs.gatewayRef,
    });
    expect(crossed.matchesOrder).toBe(false);
  });

  it('[BE-SPAY-015] sslcommerzAdapter.verify (failure) a gateway that is down is a retryable plain error, not a payment result', async () => {
    const id = attemptId(10);
    await start(id);
    mock.state.failNext = 1;
    const asked = await sslcommerzAdapter
      .verify(ctx(), view(id))
      .catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(GatewayError);
    expect((asked as GatewayError).retryable).toBe(true);
    await mock.close();
    const error = await sslcommerzAdapter
      .verify(ctx(), view(id))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).retryable).toBe(true);
    expect((error as GatewayError).message).not.toContain('127.0.0.1');
    mock = await startSslcommerzMock({ ipn: 'off' });
  });

  it('[BE-SPAY-016] sslcommerzAdapter.handleCallback (happy-path) reads the status word, tran_id and val_id of a return or IPN as a hint only', () => {
    expect(
      sslcommerzAdapter.handleCallback({
        status: 'VALID',
        tran_id: 'pa_x',
        val_id: 'v1',
      }),
    ).toEqual({ tranId: 'pa_x', gatewayRef: 'v1', hint: 'PAID' });
    expect(sslcommerzAdapter.handleCallback({ status: 'FAILED' }).hint).toBe(
      'FAILED',
    );
    expect(sslcommerzAdapter.handleCallback({ status: 'CANCELLED' }).hint).toBe(
      'CANCELLED',
    );
    expect(sslcommerzAdapter.handleCallback({ status: 'what' }).hint).toBe(
      'PENDING',
    );
    expect(sslcommerzAdapter.handleCallback({}).hint).toBe('PENDING');
  });

  it('[BE-SPAY-017] sslcommerzAdapter.refund (happy-path) a full or partial refund goes to the bank transaction; more than was paid, an unpaid one and a processing one are told apart', async () => {
    const id = attemptId(11);
    await start(id);
    await settle(id, 'success');
    const paid = await sslcommerzAdapter.verify(ctx(), view(id));
    const attempt = view(id, '1380.00', paid.gatewayRef, paid.gatewayTxnId);
    const part = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '380.00',
      reason: 'Return',
      refundKey: 'r1',
    });
    expect(part).toMatchObject({ ok: true });
    expect(part.refundId).toMatch(/^RF/);
    const over = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '1200.00',
      reason: 'Return',
      refundKey: 'r2',
    });
    expect(over).toMatchObject({ ok: false });
    mock.state.refundProcessing = true;
    expect(
      await sslcommerzAdapter.refund!(ctx(), {
        attempt,
        amount: '100.00',
        reason: 'Return',
        refundKey: 'r3',
      }),
    ).toMatchObject({ ok: true, pending: true });
    expect(
      await sslcommerzAdapter.refund!(ctx(), {
        attempt: view(id),
        amount: '1.00',
        reason: 'x',
        refundKey: 'r4',
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('bKash adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startBkashMock>>;
  let tokens: ReturnType<typeof memoryTokens>;
  const creds = () => ({
    username: mock.creds.username,
    password: mock.creds.password,
    app_key: mock.creds.app_key,
    app_secret: mock.creds.app_secret,
  });
  const ctx = (credentials: Credentials = creds()) =>
    ctxOf('BKASH', mock.origin, credentials, tokens);
  const start = (id: string, amount = '1380.00') =>
    bkashAdapter.initiatePayment(ctx(), {
      attemptId: id,
      amount,
      returnUrl: `http://shop.localhost:3003/pay/return/bkash/${id}`,
      ipnUrl: 'http://127.0.0.1:1/ipn',
      customer,
      orderNumber: 'W-1001',
    });
  const customerPays = async (redirectUrl: string, outcome = 'success') => {
    const response = await fetch(`${redirectUrl}/done`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ outcome }).toString(),
    });
    const target = new URL(response.headers.get('location')!);
    return Object.fromEntries(target.searchParams);
  };

  beforeEach(async () => {
    mock = await startBkashMock();
    tokens = memoryTokens();
  });
  afterEach(() => mock.close());

  it('[BE-SPAY-020] bkashAdapter.testCredentials (happy-path) right credentials get a token, wrong ones say so in plain words', async () => {
    expect(await bkashAdapter.testCredentials(ctx())).toEqual({
      ok: true,
      message: 'Connected to bKash.',
    });
    const wrong = await bkashAdapter.testCredentials(
      ctxOf(
        'BKASH',
        mock.origin,
        { ...creds(), app_secret: 'bad' },
        memoryTokens(),
      ),
    );
    expect(wrong).toEqual({
      ok: false,
      message: 'Wrong username, password, app key or app secret.',
    });
  });

  it('[BE-SPAY-021] bkashAdapter.initiatePayment (happy-path) create gives the bKash page and the payment id; one token serves every call', async () => {
    const started = await start(attemptId(1));
    expect(started.redirectUrl).toContain('/pay/TR');
    expect(started.gatewayRef).toMatch(/^TR/);
    await start(attemptId(2));
    expect(mock.state.tokenCalls).toBe(1);
    // A repeated invoice number is refused by bKash and reported without its words
    await expect(start(attemptId(1))).rejects.toThrow(
      'bKash did not accept the request.',
    );
  });

  it('[BE-SPAY-022] bkashAdapter.verify (happy-path) the browser returning with success leads to execute; the invoice must be ours and the amount is what bKash says', async () => {
    const id = attemptId(3);
    const started = await start(id);
    const params = await customerPays(started.redirectUrl);
    const hint = bkashAdapter.handleCallback(params);
    expect(hint).toMatchObject({
      hint: 'PAID',
      gatewayRef: started.gatewayRef,
    });
    const result = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: hint.hint, gatewayRef: hint.gatewayRef },
    );
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^TRX/);
    // A refresh (second execute) is answered "already completed": the query gives the same result
    const again = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: 'PAID', gatewayRef: started.gatewayRef },
    );
    expect(again).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
  });

  it('[BE-SPAY-023] bkashAdapter.verify (failure) failure, cancel and a payment not yet confirmed are never reported as paid', async () => {
    const fail = attemptId(4);
    const cancel = attemptId(5);
    const waiting = attemptId(6);
    const a = await start(fail);
    const b = await start(cancel);
    const c = await start(waiting);
    const failed = bkashAdapter.handleCallback(
      await customerPays(a.redirectUrl, 'failure'),
    );
    const cancelled = bkashAdapter.handleCallback(
      await customerPays(b.redirectUrl, 'cancel'),
    );
    expect(
      (
        await bkashAdapter.verify(ctx(), view(fail, '1380.00', a.gatewayRef), {
          status: failed.hint,
          gatewayRef: failed.gatewayRef,
        })
      ).status,
    ).toBe('FAILED');
    expect(
      (
        await bkashAdapter.verify(
          ctx(),
          view(cancel, '1380.00', b.gatewayRef),
          { status: cancelled.hint, gatewayRef: cancelled.gatewayRef },
        )
      ).status,
    ).toBe('CANCELLED');
    expect(
      (await bkashAdapter.verify(ctx(), view(waiting, '1380.00', c.gatewayRef)))
        .status,
    ).toBe('PENDING');
    // No payment was ever created for this attempt
    expect((await bkashAdapter.verify(ctx(), view(attemptId(7)))).status).toBe(
      'FAILED',
    );
  });

  it('[BE-SPAY-024] bkashAdapter.verify (failure) a payment id from the browser that is not the stored one is never used; an invoice that names another order does not match', async () => {
    const id = attemptId(8);
    const started = await start(id);
    await customerPays(started.redirectUrl);
    const foreign = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: 'PAID', gatewayRef: 'TRSOMEONEELSE' },
    );
    expect(foreign).toMatchObject({ status: 'PENDING', matchesOrder: false });
    await fetch(`${mock.origin}/__mock/tamper`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentID: started.gatewayRef,
        invoice: attemptId(999),
      }),
    });
    const crossed = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: 'PAID', gatewayRef: started.gatewayRef },
    );
    expect(crossed).toMatchObject({ status: 'PAID', matchesOrder: false });
  });

  it('[BE-SPAY-025] bkashAdapter.verify (happy-path) a customer who confirmed but never came back is finished from our side (query shows Authorized, then execute)', async () => {
    const id = attemptId(9);
    const started = await start(id);
    await fetch(`${mock.origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentID: started.gatewayRef }),
    });
    const result = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
    );
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
  });

  it('[BE-SPAY-026] bkashAdapter.refund (happy-path) a partial then the rest is refunded; more than was paid and an unpaid payment are refused', async () => {
    const id = attemptId(10);
    const started = await start(id);
    const hint = bkashAdapter.handleCallback(
      await customerPays(started.redirectUrl),
    );
    const paid = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: hint.hint, gatewayRef: hint.gatewayRef },
    );
    const attempt = view(id, '1380.00', started.gatewayRef, paid.gatewayTxnId);
    expect(
      await bkashAdapter.refund!(ctx(), {
        attempt,
        amount: '380.00',
        reason: 'Return',
        refundKey: 'r1',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await bkashAdapter.refund!(ctx(), {
        attempt,
        amount: '1200.00',
        reason: 'Return',
        refundKey: 'r2',
      }),
    ).toMatchObject({ ok: false });
    expect(
      await bkashAdapter.refund!(ctx(), {
        attempt,
        amount: '1000.00',
        reason: 'Return',
        refundKey: 'r3',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await bkashAdapter.refund!(ctx(), {
        attempt: view(attemptId(11), '1.00', 'TRNOPE', 'TRXNOPE'),
        amount: '1.00',
        reason: 'x',
        refundKey: 'r4',
      }),
    ).toMatchObject({ ok: false });
  });

  it('[BE-SPAY-027] bkashAdapter.initiatePayment (failure) the 2-an-hour token limit is reported in plain words and no secret is in the message', async () => {
    // Two token calls used by someone else's earlier requests, then a third inside the same hour
    const first = memoryTokens();
    await bkashAdapter.testCredentials(
      ctxOf('BKASH', mock.origin, creds(), first),
    );
    const second = memoryTokens();
    await bkashAdapter.testCredentials(
      ctxOf('BKASH', mock.origin, creds(), second),
    );
    const third = memoryTokens();
    const outcome = await bkashAdapter.testCredentials(
      ctxOf('BKASH', mock.origin, creds(), third),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('limiting token requests');
    expect(outcome.message).not.toContain(mock.creds.app_secret);
    // An hour later it works again
    await fetch(`${mock.origin}/__mock/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ advance_ms: 3_700_000 }),
    });
    expect(
      (
        await bkashAdapter.testCredentials(
          ctxOf('BKASH', mock.origin, creds(), memoryTokens()),
        )
      ).ok,
    ).toBe(true);
  });

  it('[BE-SPAY-028] bkashAdapter.handleCallback (happy-path) maps success, failure and cancel from the browser to a hint and keeps the payment id', () => {
    expect(
      bkashAdapter.handleCallback({ status: 'success', paymentID: 'TR1' }),
    ).toEqual({ gatewayRef: 'TR1', hint: 'PAID' });
    expect(bkashAdapter.handleCallback({ status: 'failure' }).hint).toBe(
      'FAILED',
    );
    expect(bkashAdapter.handleCallback({ status: 'cancel' }).hint).toBe(
      'CANCELLED',
    );
    expect(bkashAdapter.handleCallback({ status: 'x' }).hint).toBe('PENDING');
  });
});
