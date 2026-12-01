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
    // The real sandbox accepts a repeated transaction id (checked 2026-12-01), so the mock does too
    await expect(start(attemptId(1))).resolves.toBeDefined();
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

  it('[BE-SPAY-017] sslcommerzAdapter.refund (happy-path) a refund is sent to the bank transaction and is pending until SSLCommerz has paid it; more than was paid and an unpaid payment are refused', async () => {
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
    expect(part).toMatchObject({ ok: true, pending: true });
    expect(part.refundId).toMatch(/^RF/);
    const over = await sslcommerzAdapter.refund!(ctx(), {
      attempt: view(attemptId(12), '1380.00', null, 'BNKNONE'),
      amount: '1200.00',
      reason: 'Return',
      refundKey: 'r2',
    });
    expect(over).toMatchObject({ ok: false });
    expect(
      await sslcommerzAdapter.refund!(ctx(), {
        attempt: view(id),
        amount: '1.00',
        reason: 'x',
        refundKey: 'r4',
      }),
    ).toMatchObject({ ok: false });
  });

  it('[BE-SSL-001] sslcommerzAdapter.refundStatus (happy-path) a refund SSLCommerz only started stays pending (processing, refunded_on 0000-00-00) until the bank has paid it', async () => {
    const id = attemptId(13);
    await start(id);
    await settle(id, 'success');
    const paid = await sslcommerzAdapter.verify(ctx(), view(id));
    const attempt = view(id, '1380.00', paid.gatewayRef, paid.gatewayTxnId);
    const refund = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '500.00',
      reason: 'Return',
      refundKey: 'r1',
    });
    // The answer `success` only means started: it must not be reported as done
    expect(refund).toMatchObject({ ok: true, pending: true });
    expect(
      await sslcommerzAdapter.refundStatus!(ctx(), {
        attempt,
        refundId: refund.refundId!,
        amount: '500.00',
        requestedAt: Date.now(),
      }),
    ).toEqual({ state: 'PENDING' });
    await fetch(`${mock.origin}/__mock/settle-refunds`, { method: 'POST' });
    expect(
      await sslcommerzAdapter.refundStatus!(ctx(), {
        attempt,
        refundId: refund.refundId!,
        amount: '500.00',
        requestedAt: Date.now(),
      }),
    ).toEqual({ state: 'DONE' });
    expect(
      await sslcommerzAdapter.refundStatus!(ctx(), {
        attempt,
        refundId: 'nosuchref',
        amount: '500.00',
        requestedAt: Date.now(),
      }),
    ).toMatchObject({ state: 'FAILED' });
  });

  it('[BE-SSL-002] sslcommerzAdapter.refund (failure) a second refund while one is under way (answered with the EARLIER refund_ref_id) is refused, never recorded as a new refund', async () => {
    const id = attemptId(14);
    await start(id);
    await settle(id, 'success');
    const paid = await sslcommerzAdapter.verify(ctx(), view(id));
    const attempt = view(id, '1380.00', paid.gatewayRef, paid.gatewayTxnId);
    const first = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '300.00',
      reason: 'Return',
      refundKey: 'r1',
    });
    expect(first.ok).toBe(true);
    const second = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '200.00',
      reason: 'Return 2',
      refundKey: 'r2',
    });
    expect(second.ok).toBe(false);
    expect(second.refundId).toBeUndefined();
    expect(second.message).toMatch(/already has a refund under way/);
    // The same refusal holds when the answer carries no wording but names a refund we already know
    const bare = await sslcommerzAdapter.refund!(ctx(), {
      attempt,
      amount: '200.00',
      reason: 'Return 2',
      refundKey: 'r3',
      earlierRefundIds: [first.refundId!],
    });
    expect(bare.ok).toBe(false);
  });

  it('[BE-SSL-003] sslcommerzAdapter.verify (failure) wrong store credentials (APIConnect FAILED, no_of_trans_found 0) are a credentials problem, never "pending" forever', async () => {
    const id = attemptId(15);
    await start(id);
    const wrong = ctx({ store_id: 'nope', store_passwd: 'nope' });
    const asked = await sslcommerzAdapter
      .verify(wrong, view(id))
      .catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(GatewayError);
    expect((asked as GatewayError).message).toMatch(/store ID or password/);
    const withVal = await sslcommerzAdapter
      .verify(wrong, view(id), { status: 'PAID', gatewayRef: 'abc' })
      .catch((e: unknown) => e);
    expect(withVal).toBeInstanceOf(GatewayError);
  });

  it('[BE-SSL-004] sslcommerzAdapter.verify (failure) a paid session in another currency is never given an amount to compare, so it cannot be accepted as the order total', async () => {
    const id = attemptId(16);
    await start(id);
    await settle(id, 'success', { report_currency: 'USD' });
    const result = await sslcommerzAdapter.verify(ctx(), view(id));
    expect(result.status).toBe('PAID');
    expect(result.amount).toBeUndefined();
  });

  it('[BE-SSL-005] sslcommerzAdapter.verify (failure) a val_id SSLCommerz does not know (INVALID_TRANSACTION) does not fail the attempt: it is asked again by our transaction id, and a real payment is still found', async () => {
    const id = attemptId(17);
    await start(id);
    // Nothing is paid yet: the bogus val_id must not close the open attempt
    const early = await sslcommerzAdapter.verify(ctx(), view(id), {
      status: 'PAID',
      gatewayRef: 'bogusvalid123',
    });
    expect(early.status).toBe('PENDING');
    await settle(id, 'success');
    const real = await sslcommerzAdapter.verify(ctx(), view(id), {
      status: 'PAID',
      gatewayRef: 'bogusvalid123',
    });
    expect(real).toMatchObject({ status: 'PAID', amount: '1380.00' });
  });

  it('[BE-SSL-006] sslcommerzAdapter.verify (happy-path) "Success with risk" (risk_level 1) is paid and carries a note for staff; a safe payment carries none', async () => {
    const risky = attemptId(18);
    const safe = attemptId(19);
    await start(risky);
    await start(safe);
    await settle(risky, 'success', { risky: '1' });
    await settle(safe, 'success');
    const flagged = await sslcommerzAdapter.verify(ctx(), view(risky));
    expect(flagged.status).toBe('PAID');
    expect(flagged.riskNote).toMatch(/not safe/);
    expect(
      (await sslcommerzAdapter.verify(ctx(), view(safe))).riskNote,
    ).toBeUndefined();
  });

  it('[BE-SSL-007] sslcommerz mock keeps the real shapes: an unknown tran_id is an INVALID element, an abandoned session PROCESSING, duplicate and long tran_ids are accepted', async () => {
    const lookup = async (id: string) =>
      (await (
        await fetch(
          `${mock.origin}/validator/api/merchantTransIDvalidationAPI.php?${new URLSearchParams({ ...creds(), tran_id: id, format: 'json' })}`,
        )
      ).json()) as { element: Array<{ status: string }> };
    expect((await lookup('never_seen')).element[0].status).toBe('INVALID');
    const id = attemptId(20);
    await start(id);
    expect((await lookup(id)).element[0].status).toBe('PROCESSING');
    const long = `${attemptId(21)}${'x'.repeat(40)}`;
    await start(long);
    await start(id);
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
    // A repeated invoice number is refused by bKash (code 2029) and reported in our words, not bKash's
    const repeat = await start(attemptId(1)).catch((e: unknown) => e);
    expect(repeat).toBeInstanceOf(GatewayError);
    expect((repeat as GatewayError).message).toBe(
      'bKash refused this as a repeat of a recent payment. Please wait a few minutes and try again.',
    );
    // A code with no sentence of ours stays the generic one
    await expect(start(attemptId(40), '0.00')).rejects.toThrow(
      'bKash cannot take this amount.',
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

  it('[BE-SPAY-025] bkashAdapter.verify (happy-path) a customer who confirmed but never came back is finished from our side (query shows Initiated with verificationStatus Complete, then execute)', async () => {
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
    await fetch(`${mock.origin}/__mock/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ advance_ms: 11 * 60_000 }),
    });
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

  /** A gateway stand-in for the cases a mock server cannot show (timeouts) */
  function scripted(
    answer: (
      path: string,
      json: Record<string, unknown>,
    ) => Record<string, unknown> | 'timeout',
  ) {
    const log: Array<{ path: string; timeoutMs?: number }> = [];
    const fake: GatewayContext['http'] = {
      async request(input) {
        const path = new URL(input.url).pathname.replace(
          /^.*\/tokenized\/checkout\//,
          '',
        );
        log.push({ path, timeoutMs: input.timeoutMs });
        if (path.startsWith('token/')) {
          return {
            status: 200,
            body: {
              statusCode: '0000',
              id_token: 't',
              refresh_token: 'r',
              expires_in: 3600,
            },
          };
        }
        const out = answer(path, (input.json ?? {}) as Record<string, unknown>);
        if (out === 'timeout') {
          throw new GatewayError('The payment gateway did not answer.', true);
        }
        return { status: 200, body: out };
      },
    };
    return {
      log,
      ctx: { ...ctx(), http: fake, tokens: memoryTokens() } as GatewayContext,
    };
  }
  const queryBody = (id: string, extra: Record<string, unknown> = {}) => ({
    paymentID: 'TR1',
    amount: '100.00',
    merchantInvoice: id,
    transactionStatus: 'Completed',
    trxID: 'TRX1',
    verificationStatus: 'Complete',
    statusCode: '0000',
    ...extra,
  });

  it('[BE-BKASH-001] bkashAdapter.verify (happy-path) Query Payment names the invoice merchantInvoice: a paid payment found by query (reconcile, repeated callback) matches the order', async () => {
    const id = attemptId(21);
    const started = await start(id);
    await customerPays(started.redirectUrl);
    await bkashAdapter.verify(ctx(), view(id, '1380.00', started.gatewayRef), {
      status: 'PAID',
      gatewayRef: started.gatewayRef,
    });
    // No hint (the reconcile job): only Query Payment answers, and it says merchantInvoice
    const again = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
    );
    expect(again).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    const other = await bkashAdapter.verify(
      ctx(),
      view(attemptId(22), '1380.00', started.gatewayRef),
    );
    expect(other).toMatchObject({ status: 'PAID', matchesOrder: false });
  });

  it('[BE-BKASH-002] bkashAdapter.verify (happy-path) a confirmed payment is Initiated with verificationStatus Complete (no Authorized state) and is executed from our side', async () => {
    const id = attemptId(23);
    const started = await start(id);
    await customerPays(started.redirectUrl);
    const { log, ctx: c } = scripted((path) =>
      path === 'payment/status'
        ? queryBody(id, {
            transactionStatus: 'Initiated',
            trxID: undefined,
          })
        : path === 'execute'
          ? {
              ...queryBody(id),
              merchantInvoice: undefined,
              merchantInvoiceNumber: id,
            }
          : {},
    );
    const result = await bkashAdapter.verify(c, view(id, '100.00', 'TR1'));
    expect(result).toMatchObject({ status: 'PAID', matchesOrder: true });
    expect(
      log.map((l) => l.path).filter((p) => !p.startsWith('token')),
    ).toEqual(['payment/status', 'execute']);
  });

  it('[BE-BKASH-003] bkashAdapter.verify (failure) a cancelled or failed payment stays Initiated/Incomplete: the browser word closes it, with a clear message; without it the payment stays pending', async () => {
    const cancel = attemptId(24);
    const fail = attemptId(25);
    const wait = attemptId(26);
    const a = await start(cancel);
    const b = await start(fail);
    const c = await start(wait);
    const cancelled = await customerPays(a.redirectUrl, 'cancel');
    const failed = await customerPays(b.redirectUrl, 'failure');
    const hintA = bkashAdapter.handleCallback(cancelled);
    const hintB = bkashAdapter.handleCallback(failed);
    const one = await bkashAdapter.verify(
      ctx(),
      view(cancel, '1380.00', a.gatewayRef),
      { status: hintA.hint, gatewayRef: hintA.gatewayRef },
    );
    expect(one.status).toBe('CANCELLED');
    expect(one.message).toContain('cancelled');
    const two = await bkashAdapter.verify(
      ctx(),
      view(fail, '1380.00', b.gatewayRef),
      { status: hintB.hint, gatewayRef: hintB.gatewayRef },
    );
    expect(two.status).toBe('FAILED');
    expect(two.message).toContain('did not take the money');
    // Reconcile without the browser's word: bKash gives no marker, so it stays pending
    expect(
      (await bkashAdapter.verify(ctx(), view(cancel, '1380.00', a.gatewayRef)))
        .status,
    ).toBe('PENDING');
    // A cancel word on a payment the customer did confirm never cancels it
    await fetch(`${mock.origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentID: c.gatewayRef }),
    });
    expect(
      (
        await bkashAdapter.verify(ctx(), view(wait, '1380.00', c.gatewayRef), {
          status: 'CANCELLED',
          gatewayRef: c.gatewayRef,
        })
      ).status,
    ).toBe('PAID');
  });

  it('[BE-BKASH-004] bkashAdapter.refund (failure) a second refund answered with the first refund record is not ok; refundTrxID is read', async () => {
    const id = attemptId(27);
    const started = await start(id);
    await customerPays(started.redirectUrl);
    const done = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: 'PAID', gatewayRef: started.gatewayRef },
    );
    const attempt = view(id, '1380.00', started.gatewayRef, done.gatewayTxnId);
    const first = await bkashAdapter.refund!(ctx(), {
      attempt,
      amount: '300.00',
      reason: 'x',
      refundKey: 'r1',
    });
    expect(first).toMatchObject({ ok: true });
    expect(first.refundId).toMatch(/^RF/);
    const second = await bkashAdapter.refund!(ctx(), {
      attempt,
      amount: '100.00',
      reason: 'x',
      refundKey: 'r2',
    });
    expect(second.ok).toBe(false);
    expect(second.message).toContain('earlier refund');
  });

  it('[BE-BKASH-005] bkash HTTP calls wait 30 s and FetchGatewayHttp honours a per-call timeout', async () => {
    const id = attemptId(28);
    const { log, ctx: c } = scripted((path) =>
      path === 'payment/status' ? queryBody(id) : {},
    );
    await bkashAdapter.verify(c, view(id, '100.00', 'TR1'));
    expect(log.length).toBeGreaterThan(1);
    expect(log.every((l) => l.timeoutMs === 30_000)).toBe(true);
    const { createServer } = await import('node:http');
    const slow = createServer(() => undefined);
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
    const port = (slow.address() as { port: number }).port;
    const started = Date.now();
    await expect(
      http.request({
        method: 'GET',
        url: `http://127.0.0.1:${port}/x`,
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ retryable: true });
    expect(Date.now() - started).toBeLessThan(5000);
    slow.closeAllConnections();
    await new Promise((r) => slow.close(r));
  });

  it('[BE-BKASH-006] bkashAdapter (failure) an Execute that times out goes straight to Query Payment; a Refund that times out is read from Refund Status and never sent twice', async () => {
    const id = attemptId(29);
    const { log, ctx: c } = scripted((path) =>
      path === 'execute'
        ? 'timeout'
        : path === 'payment/status'
          ? queryBody(id)
          : {},
    );
    const result = await bkashAdapter.verify(c, view(id, '100.00', 'TR1'), {
      status: 'PAID',
      gatewayRef: 'TR1',
    });
    expect(result).toMatchObject({ status: 'PAID', matchesOrder: true });
    expect(
      log.map((l) => l.path).filter((p) => !p.startsWith('token')),
    ).toEqual(['execute', 'payment/status']);

    const stamp = (ms: number) => {
      const d = new Date(ms + 6 * 3_600_000).toISOString();
      return `${d.slice(0, 19)}:000 GMT+0600`;
    };
    const record = (when: number) => ({
      originalTrxID: 'TRX1',
      refundTrxID: 'RFX9',
      transactionStatus: 'Completed',
      amount: '40.00',
      completedTime: stamp(when),
      statusCode: '0000',
    });
    const input = {
      attempt: view(id, '100.00', 'TR1', 'TRX1'),
      amount: '40.00',
      reason: 'x',
      refundKey: 'r1',
    };
    let sends = 0;
    const found = scripted((path, json) => {
      if (path !== 'payment/refund') return {};
      if (json.amount !== undefined) {
        sends++;
        return 'timeout';
      }
      return record(Date.now());
    });
    expect(await bkashAdapter.refund!(found.ctx, input)).toEqual({
      ok: true,
      refundId: 'RFX9',
    });
    expect(sends).toBe(1);
    // The status shows only an old refund: unknown, so it is counted as sent (pending) and not repeated
    const old = scripted((path, json) =>
      path !== 'payment/refund'
        ? {}
        : json.amount !== undefined
          ? 'timeout'
          : record(Date.now() - 3_600_000),
    );
    const pending = await bkashAdapter.refund!(old.ctx, input);
    expect(pending).toMatchObject({ ok: true, pending: true });
    expect(old.log.filter((l) => l.path === 'payment/refund').length).toBe(2);
  });

  it('[BE-BKASH-007] bkashAdapter (failure) bKash error codes become clear customer messages; maintenance is retryable; an unknown code never shows bKash text', async () => {
    const id = attemptId(30);
    const run = async (code: string) => {
      const { ctx: c } = scripted((path) =>
        path === 'execute'
          ? { statusCode: code, statusMessage: 'RAW BKASH TEXT' }
          : {},
      );
      return bkashAdapter.verify(c, view(id, '100.00', 'TR1'), {
        status: 'PAID',
        gatewayRef: 'TR1',
      });
    };
    expect((await run('2023')).message).toContain('balance');
    for (const code of ['2014', '2015', '2016', '2018', '2019']) {
      const r = await run(code);
      expect(r.status).toBe('FAILED');
      expect(r.message).toMatch(/PIN|code|verification/i);
    }
    expect((await run('2006')).message).toContain('amount');
    expect((await run('2029')).message).toContain('repeat of a recent payment');
    expect((await run('2056')).message).toContain('start the payment again');
    const unknown = await run('2099');
    expect(unknown).toMatchObject({
      status: 'FAILED',
      message: 'bKash did not complete the payment.',
    });
    expect(JSON.stringify(unknown.message)).not.toContain('RAW');
    await expect(run('503')).rejects.toMatchObject({
      retryable: true,
      message: expect.stringContaining('maintenance'),
    });
    // Tokenized V2 shaped errors use externalCode
    const v2 = scripted((path) =>
      path === 'execute' ? { externalCode: '2023', errorMessageEn: 'x' } : {},
    );
    expect(
      (
        await bkashAdapter.verify(v2.ctx, view(id, '100.00', 'TR1'), {
          status: 'PAID',
          gatewayRef: 'TR1',
        })
      ).message,
    ).toContain('balance');
    // Refund codes
    const refund = scripted((path) =>
      path === 'payment/refund' ? { statusCode: '2072' } : {},
    );
    const out = await bkashAdapter.refund!(refund.ctx, {
      attempt: view(id, '100.00', 'TR1', 'TRX1'),
      amount: '999.00',
      reason: 'x',
      refundKey: 'r1',
    });
    expect(out.ok).toBe(false);
    expect(out.message).toContain('refund amount');
  });

  const paidAttempt = async (n: number) => {
    const id = attemptId(n);
    const started = await start(id);
    await customerPays(started.redirectUrl);
    const done = await bkashAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
      { status: 'PAID', gatewayRef: started.gatewayRef },
    );
    return view(id, '1380.00', started.gatewayRef, done.gatewayTxnId);
  };

  it('[BE-BKASH-010] bkashAdapter (happy-path) a base URL ending in /v2 speaks Tokenized V2: its paths, its id spellings, no mode, errors as externalCode, every refund of a payment listed by Refund Status', async () => {
    const id = attemptId(31);
    const log: Array<{ path: string; json: Record<string, unknown> }> = [];
    let refundMode: 'ok' | 'refused' | 'timeout' = 'ok';
    const stamp = new Date(Date.now() + 6 * 3_600_000)
      .toISOString()
      .slice(0, 19);
    // Shapes as the real V2 sandbox answers them: success carries no statusCode, errors are HTTP 400
    const answers: Record<string, () => Record<string, unknown>> = {
      'auth/grant-token': () => ({
        statusCode: '0000',
        id_token: 't',
        refresh_token: 'r',
        expires_in: 3600,
      }),
      'payment/create': () => ({
        paymentId: 'TR2',
        bkashURL: 'https://pay.test/TR2',
      }),
      'payment/execute': () => ({
        paymentId: 'TR2',
        trxId: 'TRX2',
        transactionStatus: 'Completed',
        amount: '100.00',
        merchantInvoiceNumber: id,
      }),
      'query/payment': () => ({
        paymentId: 'TR2',
        trxId: 'TRX2',
        transactionStatus: 'Completed',
        verificationStatus: 'Complete',
        amount: '100.00',
        merchantInvoice: id,
      }),
      'refund/payment/transaction': () => ({
        originalTrxId: 'TRX2',
        refundTrxId: 'RF2',
        refundTransactionStatus: 'Completed',
        refundAmount: '40.00',
        completedTime: `${stamp}:000 GMT+0600`,
      }),
      'refund/payment/status': () => ({
        originalTrxId: 'TRX2',
        refundTransactions: [
          {
            refundTrxId: 'RFOLD',
            refundTransactionStatus: 'Completed',
            refundAmount: '40.00',
            completedTime: `${stamp}:000`,
          },
          {
            refundTrxId: 'RFNEW',
            refundTransactionStatus: 'Completed',
            refundAmount: '40.00',
            completedTime: `${stamp}:000`,
          },
        ],
      }),
    };
    const fake: GatewayContext['http'] = {
      async request(input) {
        const path = new URL(input.url).pathname;
        expect(path.startsWith('/v2/tokenized-checkout/')).toBe(true);
        const op = path.replace('/v2/tokenized-checkout/', '');
        log.push({
          path: op,
          json: (input.json ?? {}) as Record<string, unknown>,
        });
        if (op === 'refund/payment/transaction' && refundMode !== 'ok') {
          if (refundMode === 'timeout') {
            throw new GatewayError('The payment gateway did not answer.', true);
          }
          return {
            status: 400,
            body: { externalCode: '2072', errorMessageEn: 'Not valid' },
          };
        }
        return { status: 200, body: answers[op]() };
      },
    };
    const v2: GatewayContext = {
      ...ctx(),
      baseUrl: 'https://tokenized.test/v2',
      http: fake,
      tokens: memoryTokens(),
    };
    const last = () => log[log.length - 1];

    const started = await bkashAdapter.initiatePayment(v2, {
      attemptId: id,
      amount: '100.00',
      returnUrl: 'http://shop.test/return',
      ipnUrl: 'http://shop.test/ipn',
      customer,
      orderNumber: 'W-1',
    });
    expect(started).toEqual({
      gatewayRef: 'TR2',
      redirectUrl: 'https://pay.test/TR2',
    });
    expect(log.map((l) => l.path)).toEqual([
      'auth/grant-token',
      'payment/create',
    ]);
    expect(last().json).not.toHaveProperty('mode');

    const paid = await bkashAdapter.verify(v2, view(id, '100.00', 'TR2'), {
      status: 'PAID',
      gatewayRef: 'TR2',
    });
    expect(paid).toMatchObject({
      status: 'PAID',
      gatewayTxnId: 'TRX2',
      matchesOrder: true,
    });
    expect(last()).toEqual({
      path: 'payment/execute',
      json: { paymentId: 'TR2' },
    });
    expect(
      await bkashAdapter.verify(v2, view(id, '100.00', 'TR2')),
    ).toMatchObject({ status: 'PAID', matchesOrder: true });
    expect(last().path).toBe('query/payment');

    const input = {
      attempt: view(id, '100.00', 'TR2', 'TRX2'),
      amount: '40.00',
      reason: 'x',
      refundKey: 'r1',
    };
    expect(await bkashAdapter.refund!(v2, input)).toEqual({
      ok: true,
      refundId: 'RF2',
    });
    expect(last().json).toMatchObject({
      paymentId: 'TR2',
      trxId: 'TRX2',
      refundAmount: '40.00',
    });
    refundMode = 'refused';
    expect((await bkashAdapter.refund!(v2, input)).message).toContain(
      'refund amount is not valid',
    );
    refundMode = 'timeout';
    // The refund we already hold is skipped; the other one in the list is the one just made
    expect(
      await bkashAdapter.refund!(v2, {
        ...input,
        earlierRefundIds: ['RFOLD'],
      }),
    ).toEqual({ ok: true, refundId: 'RFNEW' });
    expect(last().path).toBe('refund/payment/status');
  });

  it('[BE-BKASH-011] bkashAdapter.refund (failure) a second refund of the SAME amount, answered with the first record, is refused because that refund id is already ours', async () => {
    const attempt = await paidAttempt(32);
    const input = { attempt, amount: '300.00', reason: 'x', refundKey: 'r1' };
    const first = await bkashAdapter.refund!(ctx(), input);
    expect(first.ok).toBe(true);
    const second = await bkashAdapter.refund!(ctx(), {
      ...input,
      refundKey: 'r2',
      earlierRefundIds: [first.refundId!],
    });
    expect(second.ok).toBe(false);
    expect(second.refundId).toBeUndefined();
    expect(second.message).toContain('earlier refund');
  });

  it('[BE-BKASH-012] bkashAdapter.verify (failure) an Execute that bKash cannot decide (system error) is settled by Query Payment, not reported as a failed payment', async () => {
    const id = attemptId(33);
    for (const code of ['9999', '2003']) {
      const { log, ctx: c } = scripted((path) =>
        path === 'execute'
          ? { statusCode: code, statusMessage: 'System Error.' }
          : queryBody(id),
      );
      const result = await bkashAdapter.verify(c, view(id, '100.00', 'TR1'), {
        status: 'PAID',
        gatewayRef: 'TR1',
      });
      expect(result).toMatchObject({ status: 'PAID', matchesOrder: true });
      expect(log.map((l) => l.path)).toContain('payment/status');
    }
  });

  it("[BE-BKASH-013] bkashAdapter.refund (failure) a refused refund tells staff why in our words with bKash's code; their balance message is not the customer's", async () => {
    const { ctx: c } = scripted(() => ({
      statusCode: '2023',
      statusMessage: 'Insufficient Balance.',
    }));
    const out = await bkashAdapter.refund!(c, {
      attempt: view(attemptId(34), '100.00', 'TR1', 'TRX1'),
      amount: '10.00',
      reason: 'x',
      refundKey: 'r1',
    });
    expect(out).toEqual({
      ok: false,
      message:
        'The shop bKash balance is not enough for this refund (bKash code 2023: Insufficient Balance). Refund it in the bKash merchant panel if needed.',
    });
  });

  it('[BE-BKASH-015] bkashAdapter.verify (failure) just after Execute, Query Payment can answer 2033 "Transaction Not Found" for a completed payment (seen on the real sandbox): the payment stays pending, never failed', async () => {
    const id = attemptId(35);
    const lag = {
      statusCode: '2033',
      statusMessage: 'Transaction Not Found',
    };
    const hint = { status: 'PAID' as const, gatewayRef: 'TR1' };
    // Execute without an answer, and a repeated Execute ("already completed"): both are asked by query, which lags
    for (const execute of [
      'timeout' as const,
      { statusCode: '2062', statusMessage: 'already completed' },
    ]) {
      const { ctx: c } = scripted((path) =>
        path === 'execute' ? execute : lag,
      );
      const result = await bkashAdapter.verify(
        c,
        view(id, '100.00', 'TR1'),
        hint,
      );
      expect(result.status).toBe('PENDING');
    }
    // The same from the reconcile job, for a confirmed payment whose Execute does not answer
    let queries = 0;
    const { ctx: c } = scripted((path) =>
      path === 'execute'
        ? 'timeout'
        : queries++ === 0
          ? queryBody(id, {
              transactionStatus: 'Initiated',
              trxID: undefined,
            })
          : lag,
    );
    expect(
      (await bkashAdapter.verify(c, view(id, '100.00', 'TR1'))).status,
    ).toBe('PENDING');
  });
  it('[BE-SPAY-600] bkashAdapter.refundStatus (happy-path) Tokenized V2 Refund Status lists the refunds: ours is the Completed one of our amount that is not held for another refund, found by its id or, with no id, by time', async () => {
    const stamp = (ms: number) =>
      `${new Date(ms + 6 * 3_600_000).toISOString().slice(0, 19)}:000`;
    const sentAt = Date.now();
    let body: Record<string, unknown> | 'error' = {};
    const calls: Array<{ path: string; json: Record<string, unknown> }> = [];
    const http: GatewayContext['http'] = {
      async request(input) {
        const op = new URL(input.url).pathname.replace(
          '/v2/tokenized-checkout/',
          '',
        );
        if (op === 'auth/grant-token') {
          return {
            status: 200,
            body: {
              statusCode: '0000',
              id_token: 't',
              refresh_token: 'r',
              expires_in: 3600,
            },
          };
        }
        calls.push({ path: op, json: (input.json ?? {}) as never });
        return body === 'error'
          ? {
              status: 400,
              body: {
                externalCode: '2056',
                errorMessageEn: 'Invalid Payment State',
              },
            }
          : { status: 200, body };
      },
    };
    const v2: GatewayContext = {
      ...ctx(),
      baseUrl: 'https://tokenized.test/v2',
      http,
      tokens: memoryTokens(),
    };
    const record = (
      id: string,
      amount: string,
      at: number,
      state = 'Completed',
    ) => ({
      refundTrxId: id,
      refundTransactionStatus: state,
      refundAmount: amount,
      completedTime: stamp(at),
    });
    const ask = (extra: Record<string, unknown> = {}) =>
      bkashAdapter.refundStatus!(v2, {
        attempt: view('a', '100.00', 'TR2', 'TRX2'),
        refundId: null,
        amount: '40.00',
        requestedAt: sentAt,
        ...extra,
      });

    body = {
      originalTrxId: 'TRX2',
      refundTransactions: [
        record('RFOLD', '40.00', sentAt - 3_600_000),
        record('RFOTHER', '25.00', sentAt + 5_000),
        record('RFNEW', '40.00', sentAt + 5_000),
      ],
    };
    // No id of ours: the old one is before we sent, the other has another amount
    expect(await ask()).toEqual({ state: 'DONE', refundId: 'RFNEW' });
    expect(calls[0]).toEqual({
      path: 'refund/payment/status',
      json: { paymentId: 'TR2', trxId: 'TRX2' },
    });
    // The record is already held for another of our refunds: not this one
    expect(await ask({ earlierRefundIds: ['RFNEW'] })).toEqual({
      state: 'PENDING',
    });
    // With our id the record must carry that id and our amount
    expect(await ask({ refundId: 'RFNEW' })).toEqual({
      state: 'DONE',
      refundId: 'RFNEW',
    });
    expect(await ask({ refundId: 'RFOTHER' })).toEqual({ state: 'PENDING' });
    expect(await ask({ refundId: 'RFNEW', amount: '41.00' })).toEqual({
      state: 'PENDING',
    });
    // A lagging status (no records yet) and an error answer are not failures
    body = { originalTrxId: 'TRX2', refundTransactions: [] };
    expect(await ask()).toEqual({ state: 'PENDING' });
    body = 'error';
    expect(await ask()).toEqual({ state: 'PENDING' });
  });

  it('[BE-SPAY-601] bkashAdapter.refundStatus (failure) legacy Refund Status shows one record: another amount, an id we already hold, a time before we sent and a refund that is not Completed are not ours', async () => {
    const attempt = await paidAttempt(36);
    const made = await bkashAdapter.refund!(ctx(), {
      attempt,
      amount: '300.00',
      reason: 'x',
      refundKey: 'r1',
    });
    const base = {
      attempt,
      refundId: null,
      amount: '300.00',
      requestedAt: Date.now() - 60_000,
    };
    expect(await bkashAdapter.refundStatus!(ctx(), base)).toEqual({
      state: 'DONE',
      refundId: made.refundId,
    });
    expect(
      await bkashAdapter.refundStatus!(ctx(), { ...base, amount: '301.00' }),
    ).toEqual({ state: 'PENDING' });
    expect(
      await bkashAdapter.refundStatus!(ctx(), {
        ...base,
        earlierRefundIds: [made.refundId!],
      }),
    ).toEqual({ state: 'PENDING' });
    expect(
      await bkashAdapter.refundStatus!(ctx(), {
        ...base,
        requestedAt: Date.now() + 60 * 60_000,
      }),
    ).toEqual({ state: 'PENDING' });
    expect(
      await bkashAdapter.refundStatus!(ctx(), {
        ...base,
        refundId: 'RFSOMEONEELSE',
      }),
    ).toEqual({ state: 'PENDING' });
    // A payment that was never refunded: bKash answers an error code, which is "not yet", never a failure
    const unrefunded = await paidAttempt(37);
    expect(
      await bkashAdapter.refundStatus!(ctx(), { ...base, attempt: unrefunded }),
    ).toEqual({ state: 'PENDING' });
  });
});
