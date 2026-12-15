import { startEpsMock } from '../../../../test/payment-mocks/eps-mock';
import { startAamarpayMock } from '../../../../test/payment-mocks/aamarpay-mock';
import { startPortwalletMock } from '../../../../test/payment-mocks/portwallet-mock';
import { startShurjopayMock } from '../../../../test/payment-mocks/shurjopay-mock';
import {
  Credentials,
  GatewayContext,
  GatewayError,
  TokenSource,
} from '../gateway-adapter';
import { FetchGatewayHttp } from '../gateway-http';
import { aamarpayAdapter } from './aamarpay.adapter';
import { epsAdapter } from './eps.adapter';
import { portwalletAdapter } from './portwallet.adapter';
import { shurjopayAdapter } from './shurjopay.adapter';

/** Contract tests for the Step 9 adapters, each against the mock of its gateway */
const http = new FetchGatewayHttp();

function memoryTokens(): TokenSource & { calls: number } {
  let cached: { token: string; until: number } | null = null;
  const source = {
    calls: 0,
    async token(request: Parameters<TokenSource['token']>[0]) {
      if (cached && cached.until > Date.now() + 60_000) return cached.token;
      source.calls++;
      const next = await request('grant', null);
      cached = {
        token: next.token,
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
  gateway: GatewayContext['gateway'],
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
const input = (id: string, amount = '1380.00') => ({
  attemptId: id,
  amount,
  returnUrl: `http://shop.localhost:3003/pay/return/x/${id}`,
  ipnUrl: 'http://127.0.0.1:1/ipn',
  customer,
  orderNumber: 'W-1001',
});
const complete = (
  origin: string,
  tran_id: string,
  outcome = 'success',
  extra: Record<string, string> = {},
) =>
  fetch(`${origin}/__mock/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tran_id, outcome, ...extra }).toString(),
  });

describe('aamarPay adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startAamarpayMock>>;
  const creds = (): Credentials => ({
    store_id: mock.creds.store_id,
    signature_key: mock.creds.signature_key,
  });
  const ctx = (c: Credentials = creds()) => ctxOf('AAMARPAY', mock.origin, c);
  beforeAll(async () => {
    mock = await startAamarpayMock({ ipn: 'off' });
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(() => {
    mock.state.failNext = 0;
  });

  it('[BE-SPAY-200] aamarpayAdapter.testCredentials (happy-path) right keys connect, wrong keys say so in plain words without the gateway text', async () => {
    await expect(aamarpayAdapter.testCredentials(ctx())).resolves.toEqual({
      ok: true,
      message: 'Connected to aamarPay.',
    });
    const bad = await aamarpayAdapter.testCredentials(
      ctx({ store_id: 'x', signature_key: 'not-the-key' }),
    );
    expect(bad).toEqual({
      ok: false,
      message: 'Wrong store ID or signature key.',
    });
    expect(JSON.stringify(bad)).not.toContain('not-the-key');
  });

  it('[BE-SPAY-201] aamarpayAdapter.initiatePayment (happy-path) a session gives the hosted page and the track id; an amount below one taka is refused', async () => {
    const started = await aamarpayAdapter.initiatePayment(
      ctx(),
      input(attemptId(1)),
    );
    expect(started.redirectUrl).toMatch(/\/paynow\.php\?track=AAM/);
    expect(started.gatewayRef).toMatch(/^AAM/);
    await expect(
      aamarpayAdapter.initiatePayment(ctx(), input(attemptId(2), '0.50')),
    ).rejects.toBeInstanceOf(GatewayError);
  });

  it('[BE-SPAY-202] aamarpayAdapter.verify (happy-path) a paid transaction verifies by our id with the amount and the bank id; the stored answer holds no key or customer detail', async () => {
    const id = attemptId(3);
    await aamarpayAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id);
    const result = await aamarpayAdapter.verify(ctx(), view(id));
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^BNK/);
    const stored = JSON.stringify(result.raw);
    for (const leak of [
      mock.creds.signature_key,
      mock.creds.store_id,
      '4111XXXX',
      '01712345678',
      'Rina',
    ]) {
      expect(stored).not.toContain(leak);
    }
  });

  it('[BE-SPAY-203] aamarpayAdapter.verify (failure) failed, cancelled, unfinished and unknown transactions are never reported as paid', async () => {
    const failed = attemptId(4);
    const cancelled = attemptId(5);
    const waiting = attemptId(6);
    for (const id of [failed, cancelled, waiting]) {
      await aamarpayAdapter.initiatePayment(ctx(), input(id));
    }
    await complete(mock.origin, failed, 'fail');
    await complete(mock.origin, cancelled, 'cancel');
    expect((await aamarpayAdapter.verify(ctx(), view(failed))).status).toBe(
      'FAILED',
    );
    // The real check API never records a cancel: only the browser coming back through the cancel address says so
    expect((await aamarpayAdapter.verify(ctx(), view(cancelled))).status).toBe(
      'PENDING',
    );
    // ... and it is provisional, because the same page can still be paid after it
    expect(
      await aamarpayAdapter.verify(ctx(), view(cancelled), {
        status: 'CANCELLED',
      }),
    ).toMatchObject({ status: 'CANCELLED', provisional: true });
    expect(
      (
        await aamarpayAdapter.verify(ctx(), view(failed), {
          status: 'CANCELLED',
        })
      ).status,
    ).toBe('FAILED');
    expect((await aamarpayAdapter.verify(ctx(), view(waiting))).status).toBe(
      'PENDING',
    );
    const unknown = await aamarpayAdapter.verify(ctx(), view(attemptId(99)));
    expect(unknown.status).toBe('PENDING');
    expect(unknown.amount).toBeUndefined();
  });

  it('[BE-SPAY-204] aamarpayAdapter.verify (failure) a different amount is reported as that amount, never silently accepted, and wrong store keys never read as paid', async () => {
    const id = attemptId(7);
    await aamarpayAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id, 'success', { report_amount: '10.00' });
    const result = await aamarpayAdapter.verify(ctx(), view(id));
    expect(result.status).toBe('PAID');
    expect(result.amount).toBe('10.00');
    const wrongKeys = await aamarpayAdapter.verify(
      ctx({ store_id: 'other', signature_key: 'nope' }),
      view(id),
    );
    expect(wrongKeys.status).toBe('PENDING');
  });

  it('[BE-SPAY-205] aamarpayAdapter.verify (failure) a gateway that is down is a retryable plain error, not a payment result', async () => {
    mock.state.failNext = 1;
    const error = await aamarpayAdapter
      .verify(ctx(), view(attemptId(8)))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).retryable).toBe(true);
  });

  it('[BE-SPAY-206] aamarpayAdapter.handleCallback (happy-path) reads our id, the gateway id and the status word as a hint only; there is no refund call', () => {
    expect(
      aamarpayAdapter.handleCallback({
        mer_txnid: 'pa_x',
        pg_txnid: 'AAM1',
        pay_status: 'Successful',
      }),
    ).toEqual({ tranId: 'pa_x', gatewayRef: 'AAM1', hint: 'PAID' });
    expect(aamarpayAdapter.handleCallback({ pay_status: 'Failed' }).hint).toBe(
      'FAILED',
    );
    expect(
      aamarpayAdapter.handleCallback({ pay_status: 'Cancelled' }).hint,
    ).toBe('CANCELLED');
    expect(
      aamarpayAdapter.handleCallback({ aamarpay_result: 'cancel' }).hint,
    ).toBe('CANCELLED');
    expect(aamarpayAdapter.handleCallback({}).hint).toBe('PENDING');
    expect(aamarpayAdapter).not.toHaveProperty('refund');
    expect(aamarpayAdapter.webhookSetup).toBe('ask-support');
  });
});

describe('ShurjoPay adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startShurjopayMock>>;
  const creds = (): Credentials => ({
    username: mock.creds.username,
    password: mock.creds.password,
    prefix: mock.creds.prefix,
  });
  const ctx = (c: Credentials = creds(), tokens?: TokenSource) =>
    ctxOf('SHURJOPAY', mock.origin, c, tokens);
  beforeAll(async () => {
    mock = await startShurjopayMock();
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(() => {
    mock.state.failNext = 0;
    mock.state.expireOnNextCall = false;
  });

  it('[BE-SPAY-230] shurjopayAdapter.testCredentials (happy-path) the login is the test: right keys connect, a wrong password says so in plain words', async () => {
    await expect(shurjopayAdapter.testCredentials(ctx())).resolves.toEqual({
      ok: true,
      message: 'Connected to ShurjoPay.',
    });
    const bad = await shurjopayAdapter.testCredentials(
      ctx({ ...creds(), password: 'not-the-password' }),
    );
    expect(bad).toEqual({ ok: false, message: 'Wrong username or password.' });
  });

  it('[BE-SPAY-231] shurjopayAdapter.initiatePayment (happy-path) token then secret-pay gives the hosted page and ShurjoPay order id; one token serves the whole payment', async () => {
    const tokens = memoryTokens();
    const before = mock.state.tokenCalls;
    const started = await shurjopayAdapter.initiatePayment(
      ctx(creds(), tokens),
      input(attemptId(31)),
    );
    expect(started.redirectUrl).toContain('/checkout/');
    expect(started.gatewayRef).toMatch(new RegExp(`^${mock.creds.prefix}`));
    expect(mock.state.tokenCalls - before).toBe(1);
    await expect(
      shurjopayAdapter.initiatePayment(ctx(), input(attemptId(32), '0.50')),
    ).rejects.toBeInstanceOf(GatewayError);
  });

  it('[BE-SPAY-232] shurjopayAdapter.verify (happy-path) a paid order verifies by the stored order id with our order id, the amount and the bank id', async () => {
    const id = attemptId(33);
    const started = await shurjopayAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id);
    const result = await shurjopayAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
    );
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^SP/);
    const stored = JSON.stringify(result.raw);
    for (const leak of ['4111XXXX', '01712345678', 'rina@example.com']) {
      expect(stored).not.toContain(leak);
    }
  });

  it('[BE-SPAY-233] shurjopayAdapter.verify (failure) failed, cancelled and unfinished orders are never paid; the browser id is never used and a missing stored id is a failure', async () => {
    const ids = [attemptId(34), attemptId(35), attemptId(36)];
    const refs: string[] = [];
    for (const id of ids) {
      refs.push(
        (await shurjopayAdapter.initiatePayment(ctx(), input(id))).gatewayRef,
      );
    }
    await complete(mock.origin, ids[0], 'fail');
    await complete(mock.origin, ids[1], 'cancel');
    const status = async (i: number) =>
      (await shurjopayAdapter.verify(ctx(), view(ids[i], '1380.00', refs[i])))
        .status;
    expect(await status(0)).toBe('FAILED');
    expect(await status(1)).toBe('CANCELLED');
    expect(await status(2)).toBe('PENDING');
    expect(
      (await shurjopayAdapter.verify(ctx(), view(attemptId(37)))).status,
    ).toBe('FAILED');
  });

  it('[BE-SPAY-234] shurjopayAdapter.verify (failure) an order that names another attempt, and another amount, are reported as such', async () => {
    const id = attemptId(38);
    const other = attemptId(39);
    const ref = (await shurjopayAdapter.initiatePayment(ctx(), input(id)))
      .gatewayRef;
    await complete(mock.origin, id, 'success', { report_amount: '10.00' });
    const amount = await shurjopayAdapter.verify(
      ctx(),
      view(id, '1380.00', ref),
    );
    expect(amount.amount).toBe('10.00');
    const wrong = await shurjopayAdapter.verify(
      ctx(),
      view(other, '1380.00', ref),
    );
    expect(wrong.matchesOrder).toBe(false);
  });

  it('[BE-SPAY-235] shurjopayAdapter.verify (happy-path) a token ShurjoPay ended early is replaced once and the call goes through; a gateway that is down is a retryable plain error', async () => {
    const id = attemptId(40);
    const tokens = memoryTokens();
    const ref = (
      await shurjopayAdapter.initiatePayment(ctx(creds(), tokens), input(id))
    ).gatewayRef;
    await complete(mock.origin, id);
    mock.state.expireOnNextCall = true;
    const result = await shurjopayAdapter.verify(
      ctx(creds(), tokens),
      view(id, '1380.00', ref),
    );
    expect(result.status).toBe('PAID');
    expect(tokens.calls).toBe(2);
    mock.state.expireOnNextCall = true;
    const again = await shurjopayAdapter.initiatePayment(
      ctx(creds(), tokens),
      input(attemptId(41)),
    );
    expect(again.gatewayRef).toMatch(new RegExp(`^${mock.creds.prefix}`));
    expect(tokens.calls).toBe(3);
    const unknown = await shurjopayAdapter.verify(
      ctx(creds(), tokens),
      view(id, '1380.00', 'NOKunknown'),
    );
    expect(unknown).toMatchObject({ status: 'PENDING', matchesOrder: true });
    mock.state.failNext = 1;
    const error = await shurjopayAdapter
      .verify(ctx(creds(), tokens), view(id, '1380.00', ref))
      .catch((e: unknown) => e);
    expect((error as GatewayError).retryable).toBe(true);
  });

  it('[BE-SPAY-237] shurjopayAdapter.initiatePayment (failure) a start that ShurjoPay answers badly once is asked again and goes through; two bad answers in a row are a retryable error after exactly one more try; a refusal is never repeated', async () => {
    const base = ctx();
    const unreadable = () =>
      new GatewayError(
        'The payment gateway gave an answer we could not read.',
        true,
      );
    /** The real calls to the mock, except that the first `bad` calls of `secret-pay` fail like the answer seen on staging */
    const scripted = (bad: number) => {
      const calls = { token: 0, secretPay: 0 };
      const http: GatewayContext['http'] = {
        request: (call) => {
          if (call.url.endsWith('/get_token')) calls.token += 1;
          if (call.url.endsWith('/secret-pay')) {
            calls.secretPay += 1;
            if (calls.secretPay <= bad) return Promise.reject(unreadable());
          }
          return base.http.request(call);
        },
      };
      return { ctx: { ...base, http }, calls };
    };
    // One bad answer, then a good one: the customer never sees the first
    const once = scripted(1);
    const started = await shurjopayAdapter.initiatePayment(
      once.ctx,
      input(attemptId(50)),
    );
    expect(started.redirectUrl).toBeTruthy();
    expect(started.gatewayRef).toMatch(new RegExp(`^${mock.creds.prefix}`));
    expect(once.calls.secretPay).toBe(2);
    // Two bad answers in a row: the plain retryable error, after exactly one more try
    const twice = scripted(2);
    const failed = await shurjopayAdapter
      .initiatePayment(twice.ctx, input(attemptId(51)))
      .catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(GatewayError);
    expect((failed as GatewayError).retryable).toBe(true);
    expect(twice.calls.secretPay).toBe(2);
    // A refusal (wrong login) is not something asking again can fix: the login is tried once
    const refusal = scripted(0);
    const refused = await shurjopayAdapter
      .initiatePayment(
        {
          ...refusal.ctx,
          credentials: { ...creds(), password: 'wrong-password' },
          tokens: memoryTokens(),
        },
        input(attemptId(52)),
      )
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(GatewayError);
    expect((refused as GatewayError).retryable).toBe(false);
    expect(refusal.calls.token).toBe(1);
    expect(refusal.calls.secretPay).toBe(0);
  });

  it('[BE-SPAY-236] shurjopayAdapter.handleCallback (happy-path) the return names only the gateway order id and decides nothing; its IPN address is given to ShurjoPay support and there is no refund call', () => {
    expect(shurjopayAdapter.handleCallback({ order_id: 'NOK1' })).toEqual({
      gatewayRef: 'NOK1',
      hint: 'PENDING',
    });
    expect(shurjopayAdapter.webhookSetup).toBe('ask-support');
    expect(shurjopayAdapter).not.toHaveProperty('refund');
  });
});

describe('PortWallet adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startPortwalletMock>>;
  const creds = (): Credentials => ({
    app_key: mock.creds.app_key,
    secret_key: mock.creds.secret_key,
  });
  const ctx = (c: Credentials = creds()) => ctxOf('PORTWALLET', mock.origin, c);
  beforeAll(async () => {
    mock = await startPortwalletMock({ ipn: 'off' });
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(async () => {
    mock.state.failNext = 0;
    mock.clock.offset = 0;
  });

  it('[BE-SPAY-260] portwalletAdapter.testCredentials (happy-path) right keys connect; a wrong secret, and a server clock that is off, are refused in plain words', async () => {
    await expect(portwalletAdapter.testCredentials(ctx())).resolves.toEqual({
      ok: true,
      message: 'Connected to PortWallet.',
    });
    const bad = await portwalletAdapter.testCredentials(
      ctx({ ...creds(), secret_key: 'wrong-secret-1' }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/Wrong app key or secret key/);
    expect(JSON.stringify(bad)).not.toContain('wrong-secret-1');
    mock.clock.offset = 3_600_000;
    expect((await portwalletAdapter.testCredentials(ctx())).ok).toBe(false);
  });

  it('[BE-SPAY-261] portwalletAdapter.initiatePayment (happy-path) an invoice gives the hosted page and the invoice id; an amount below one taka is refused', async () => {
    const started = await portwalletAdapter.initiatePayment(
      ctx(),
      input(attemptId(61)),
    );
    expect(started.redirectUrl).toContain('/pay/PW');
    expect(started.gatewayRef).toMatch(/^PW/);
    await expect(
      portwalletAdapter.initiatePayment(ctx(), input(attemptId(62), '0.50')),
    ).rejects.toBeInstanceOf(GatewayError);
  });

  it('[BE-SPAY-262] portwalletAdapter.verify (happy-path) a paid invoice verifies by the stored invoice id with our reference, the amount and the transaction id', async () => {
    const id = attemptId(63);
    const started = await portwalletAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id);
    const result = await portwalletAdapter.verify(
      ctx(),
      view(id, '1380.00', started.gatewayRef),
    );
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^PWT/);
    const stored = JSON.stringify(result.raw);
    for (const leak of ['01712345678', 'rina@example.com', 'Rina']) {
      expect(stored).not.toContain(leak);
    }
  });

  it('[BE-SPAY-263] portwalletAdapter.verify (failure) rejected, cancelled and unfinished invoices are never paid; an invoice that carries another reference does not match; one without a reference still matches by invoice id', async () => {
    const ids = [attemptId(64), attemptId(65), attemptId(66), attemptId(67)];
    const refs: string[] = [];
    for (const id of ids) {
      refs.push(
        (await portwalletAdapter.initiatePayment(ctx(), input(id))).gatewayRef,
      );
    }
    await complete(mock.origin, ids[0], 'fail');
    await complete(mock.origin, ids[1], 'cancel');
    const run = (i: number, as = ids[i]) =>
      portwalletAdapter.verify(ctx(), view(as, '1380.00', refs[i]));
    expect((await run(0)).status).toBe('FAILED');
    expect((await run(1)).status).toBe('CANCELLED');
    expect((await run(2)).status).toBe('PENDING');
    await complete(mock.origin, ids[3], 'success', { hide_reference: '1' });
    expect((await run(3)).matchesOrder).toBe(true);
    await complete(mock.origin, ids[2], 'success');
    expect((await run(2, attemptId(98))).matchesOrder).toBe(false);
    expect(
      (await portwalletAdapter.verify(ctx(), view(attemptId(97)))).status,
    ).toBe('FAILED');
  });

  it('[BE-SPAY-264] portwalletAdapter.verify (failure) another amount is reported as that amount; keys that are refused and a gateway that is down are retryable plain errors', async () => {
    const id = attemptId(68);
    const ref = (await portwalletAdapter.initiatePayment(ctx(), input(id)))
      .gatewayRef;
    await complete(mock.origin, id, 'success', { report_amount: '10' });
    expect(
      (await portwalletAdapter.verify(ctx(), view(id, '1380.00', ref))).amount,
    ).toBe('10.00');
    const refused = await portwalletAdapter
      .verify(
        ctx({ ...creds(), secret_key: 'nope-nope-nope' }),
        view(id, '1380.00', ref),
      )
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(GatewayError);
    mock.state.failNext = 1;
    const down = await portwalletAdapter
      .verify(ctx(), view(id, '1380.00', ref))
      .catch((e: unknown) => e);
    expect((down as GatewayError).retryable).toBe(true);
  });

  it('[BE-SPAY-265] portwalletAdapter.handleCallback (happy-path) reads the invoice id, our reference when it is there and the status word as a hint only', () => {
    expect(
      portwalletAdapter.handleCallback({
        invoice_id: 'PW1',
        status: 'ACCEPTED',
      }),
    ).toEqual({ tranId: undefined, gatewayRef: 'PW1', hint: 'PAID' });
    expect(
      portwalletAdapter.handleCallback({ invoice: 'PW2', status: 'REJECTED' }),
    ).toMatchObject({ gatewayRef: 'PW2', hint: 'FAILED' });
    expect(portwalletAdapter.handleCallback({ status: 'CANCELLED' }).hint).toBe(
      'CANCELLED',
    );
    expect(portwalletAdapter.handleCallback({}).hint).toBe('PENDING');
    expect(portwalletAdapter.webhookSetup).toBe('per-request');
  });

  it('[BE-SPAY-266] portwalletAdapter.refund (happy-path) a refund is asynchronous: the request is accepted as pending; more than was paid, an unpaid invoice and a missing invoice are refused', async () => {
    const id = attemptId(69);
    const ref = (await portwalletAdapter.initiatePayment(ctx(), input(id)))
      .gatewayRef;
    const attempt = {
      id,
      amount: '1380.00',
      gatewayRef: ref,
      gatewayTxnId: null,
    };
    const ask = (amount: string) =>
      portwalletAdapter.refund!(ctx(), {
        attempt,
        amount,
        reason: 'Returned',
        refundKey: 'rk1',
      });
    expect((await ask('100.00')).ok).toBe(false);
    await complete(mock.origin, id);
    const first = await ask('300.00');
    expect(first).toMatchObject({ ok: true, pending: true });
    expect(first.refundId).toMatch(/^RF/);
    mock.state.replayRefund = true;
    const replayed = await portwalletAdapter.refund!(ctx(), {
      attempt,
      amount: '300.00',
      reason: 'Returned',
      refundKey: 'rk3',
      earlierRefundIds: [first.refundId!],
    });
    expect(replayed.ok).toBe(false);
    expect(replayed.refundId).toBeUndefined();
    expect(replayed.message).toMatch(/earlier refund/);
    expect((await ask('2000.00')).ok).toBe(false);
    expect(
      (
        await portwalletAdapter.refund!(ctx(), {
          attempt: { ...attempt, gatewayRef: null },
          amount: '1.00',
          reason: 'x',
          refundKey: 'rk2',
        })
      ).ok,
    ).toBe(false);
  });
});

describe('EPS adapter against its mock', () => {
  let mock: Awaited<ReturnType<typeof startEpsMock>>;
  const creds = (): Credentials => ({ ...mock.creds });
  const ctx = (c: Credentials = creds(), tokens?: TokenSource) =>
    ctxOf('EPS', mock.origin, c, tokens);
  beforeAll(async () => {
    mock = await startEpsMock();
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(() => {
    mock.state.failNext = 0;
    mock.state.expireOnNextCall = false;
  });

  it('[BE-SPAY-290] epsAdapter.testCredentials (happy-path) the signed token call is the test: right keys connect; a wrong hash key, a wrong password and a wrong username say so in plain words and never repeat a secret', async () => {
    await expect(epsAdapter.testCredentials(ctx())).resolves.toEqual({
      ok: true,
      message: 'Connected to EPS.',
    });
    for (const wrong of <Credentials[]>[
      { hash_key: 'wrong-hash-key-123' },
      { password: 'not-the-password' },
      { username: 'someone@else.test' },
    ]) {
      const bad = await epsAdapter.testCredentials(
        ctx({ ...creds(), ...wrong }),
      );
      expect(bad).toEqual({
        ok: false,
        message: 'Wrong username, password or hash key.',
      });
      expect(JSON.stringify(bad)).not.toContain(Object.values(wrong)[0]);
    }
  });

  it("[BE-SPAY-291] epsAdapter.initiatePayment (happy-path) a signed initialise gives the hosted page and EPS's transaction id; an amount below one taka and a refused merchant are plain errors", async () => {
    const started = await epsAdapter.initiatePayment(
      ctx(),
      input(attemptId(91)),
    );
    expect(started.redirectUrl).toMatch(/\/PG\?data=[0-9a-f-]{36}$/);
    expect(started.gatewayRef).toMatch(/^[0-9a-f-]{36}$/);
    // EPS refuses a repeated order id, so a customer's second try for the same order must not repeat one
    await expect(
      epsAdapter.initiatePayment(ctx(), input(attemptId(90))),
    ).resolves.toHaveProperty('redirectUrl');
    await expect(
      epsAdapter.initiatePayment(ctx(), input(attemptId(92), '0.50')),
    ).rejects.toBeInstanceOf(GatewayError);
    await expect(
      epsAdapter.initiatePayment(
        ctx({ ...creds(), store_id: 'other' }),
        input(attemptId(93)),
      ),
    ).rejects.toThrow('EPS did not accept the request.');
  });

  it('[BE-SPAY-292] epsAdapter.verify (happy-path) a paid transaction verifies by our id with TotalAmount, the EPS id and our transaction id; the stored answer holds no customer detail', async () => {
    const id = attemptId(94);
    await epsAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id);
    const result = await epsAdapter.verify(ctx(), view(id));
    expect(result).toMatchObject({
      status: 'PAID',
      amount: '1380.00',
      matchesOrder: true,
    });
    expect(result.gatewayTxnId).toMatch(/^[0-9a-f-]{36}$/);
    const stored = JSON.stringify(result.raw);
    for (const leak of ['rina@example.com', '01712345678', 'Rina']) {
      expect(stored).not.toContain(leak);
    }
  });

  it('[BE-SPAY-293] epsAdapter.verify (failure) a failed payment is failed; "Cancel" is a cancel only when the browser came back saying so, otherwise (an unfinished payment) it stays pending; an unknown transaction is pending', async () => {
    const failed = attemptId(95);
    const cancelled = attemptId(96);
    const waiting = attemptId(97);
    for (const id of [failed, cancelled, waiting]) {
      await epsAdapter.initiatePayment(ctx(), input(id));
    }
    await complete(mock.origin, failed, 'fail');
    await complete(mock.origin, cancelled, 'cancel');
    expect((await epsAdapter.verify(ctx(), view(failed))).status).toBe(
      'FAILED',
    );
    expect((await epsAdapter.verify(ctx(), view(cancelled))).status).toBe(
      'PENDING',
    );
    expect(
      (await epsAdapter.verify(ctx(), view(cancelled), { status: 'CANCELLED' }))
        .status,
    ).toBe('CANCELLED');
    expect((await epsAdapter.verify(ctx(), view(waiting))).status).toBe(
      'PENDING',
    );
    expect(
      (await epsAdapter.verify(ctx(), view(waiting), { status: 'PAID' }))
        .status,
    ).toBe('PENDING');
    const unknown = await epsAdapter.verify(ctx(), view(attemptId(98)));
    expect(unknown.status).toBe('PENDING');
    expect(unknown.amount).toBeUndefined();
  });

  it('[BE-SPAY-294] epsAdapter.verify (failure) another amount is reported as that amount, and a gateway that is down or a token EPS ended early are handled: a retryable plain error, and one new token', async () => {
    const id = attemptId(99);
    await epsAdapter.initiatePayment(ctx(), input(id));
    await complete(mock.origin, id, 'success', { report_amount: '10.00' });
    expect((await epsAdapter.verify(ctx(), view(id))).amount).toBe('10.00');
    mock.state.failNext = 1;
    const down = await epsAdapter
      .verify(ctx(), view(id))
      .catch((e: unknown) => e);
    expect((down as GatewayError).retryable).toBe(true);
    const tokens = memoryTokens();
    await epsAdapter.verify(ctx(creds(), tokens), view(id));
    mock.state.expireOnNextCall = true;
    expect(
      (await epsAdapter.verify(ctx(creds(), tokens), view(id))).status,
    ).toBe('PAID');
    expect(tokens.calls).toBe(2);
  });

  it('[BE-SPAY-295] epsAdapter.handleCallback (happy-path) reads our id, the EPS id and the Status word as a hint only; there is no IPN use and no refund call', () => {
    expect(
      epsAdapter.handleCallback({
        MerchantTransactionId: 'pa_x',
        EPSTransactionId: 'E1',
        Status: 'Success',
      }),
    ).toEqual({ tranId: 'pa_x', gatewayRef: 'E1', hint: 'PAID' });
    // As the real return sends them: stray spaces in names and values
    expect(
      epsAdapter.handleCallback({
        Status: 'Success',
        MerchantTransactionId: 'pa_x',
        'EPSTransactionId ': ' 42633371312015 ',
        ' ErrorCode': '',
      }),
    ).toEqual({
      tranId: 'pa_x',
      gatewayRef: '42633371312015',
      hint: 'PAID',
    });
    expect(epsAdapter.handleCallback({ Status: 'Failed' }).hint).toBe('FAILED');
    expect(epsAdapter.handleCallback({ Status: 'Cancel' }).hint).toBe(
      'CANCELLED',
    );
    expect(epsAdapter.handleCallback({}).hint).toBe('PENDING');
    expect(epsAdapter.webhookSetup).toBe('none');
    expect(epsAdapter).not.toHaveProperty('refund');
  });
});
