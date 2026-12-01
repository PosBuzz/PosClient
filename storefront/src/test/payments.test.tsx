// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as payStart } from '@/app/api/pay/start/route';
import { POST as payState } from '@/app/api/pay/state/route';
import { GET as returnGet, POST as returnPost } from '@/app/(shop)/pay/return/[gateway]/[attempt]/route';
import { CartButton } from '@/components/CartButton';
import { CartProvider } from '@/components/CartProvider';
import { CheckoutView } from '@/components/CheckoutView';
import { CART_KEY } from '@/lib/cart-store';
import type { PaymentMethodInfo } from '@/lib/contract';
import { parseOrderRequest, parsePaymentStart, returnParams } from '@/lib/requests';
import { apiPath, config, fakeFetch, json, quote, type Call } from './fixtures';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {} }) }));

const methods: PaymentMethodInfo[] = [
  { method: 'COD', instructions: null },
  { method: 'MANUAL_BKASH', instructions: 'Use Send Money', account_number: '01712345678' },
  { method: 'ONLINE', gateway: 'sslcommerz', label: 'Card, bKash, Nagad, banks', instructions: null, test_mode: true },
];
const wait = { timeout: 3000 };

const base = {
  idempotency_key: 'abcdefghijklmnop1234',
  items: [{ variant_id: 11, qty: 1 }],
  customer: { name: 'Rina', phone: '01712345678' },
  address: { line: 'House 5, Road 3', area: 'INSIDE_DHAKA' },
  consent: { terms: true },
};

describe('order request payment fields', () => {
  it('[SF-PAY-001] no method means cash on delivery, and each method carries only its own extra field', () => {
    expect(parseOrderRequest(base)).toMatchObject({ ok: true, value: { payment_method: 'COD' } });
    const online = parseOrderRequest({ ...base, payment_method: 'ONLINE', payment_gateway: 'bkash', payment_ref: 'ignored' });
    expect(online).toMatchObject({ ok: true, value: { payment_method: 'ONLINE', payment_gateway: 'bkash' } });
    expect((online as { value: object }).value).not.toHaveProperty('payment_ref');
    const manual = parseOrderRequest({ ...base, payment_method: 'MANUAL_NAGAD', payment_ref: ' 9A8B7C6D5E ', payment_gateway: 'bkash' });
    expect(manual).toMatchObject({ ok: true, value: { payment_method: 'MANUAL_NAGAD', payment_ref: '9A8B7C6D5E' } });
    expect((manual as { value: object }).value).not.toHaveProperty('payment_gateway');
  });

  it('[SF-PAY-002] an unknown method, a missing gateway and a bad transaction ID are refused in plain words', () => {
    expect(parseOrderRequest({ ...base, payment_method: 'CHEQUE' })).toEqual({ ok: false, message: 'Choose how you will pay.' });
    expect(parseOrderRequest({ ...base, payment_method: 'ONLINE' })).toEqual({ ok: false, message: 'Choose a payment method.' });
    expect(parseOrderRequest({ ...base, payment_method: 'ONLINE', payment_gateway: 'nagad' })).toMatchObject({ ok: false });
    for (const ref of ['', 'abc', 'has space 1234', 'x'.repeat(21)]) {
      expect(parseOrderRequest({ ...base, payment_method: 'MANUAL_BKASH', payment_ref: ref })).toEqual({
        ok: false,
        message: 'Enter the transaction ID from bKash or Nagad (6 to 20 letters and numbers).',
      });
    }
  });

  it('[SF-PAY-003] paying later needs the order number, the phone and a known gateway; a gateway return passes on only its few known fields', () => {
    expect(parsePaymentStart({ order: 'w-1001', phone: '+8801712345678', gateway: 'sslcommerz' })).toEqual({ ok: true, value: { order: 'W-1001', phone: '01712345678', gateway: 'sslcommerz' } });
    expect(parsePaymentStart({ order: 'nope', phone: '01712345678', gateway: 'bkash' })).toMatchObject({ ok: false });
    expect(parsePaymentStart({ order: 'W-1', phone: '123', gateway: 'bkash' })).toMatchObject({ ok: false });
    expect(parsePaymentStart({ order: 'W-1', phone: '01712345678', gateway: 'x' })).toMatchObject({ ok: false });
    expect(returnParams({ status: 'VALID', tran_id: 'pa_x', val_id: 'v', evil: 'x', amount: 'y'.repeat(400), paymentID: 'TR1' })).toEqual({ status: 'VALID', tran_id: 'pa_x', val_id: 'v', paymentID: 'TR1' });
  });
});

describe('gateway return and pay routes', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  const context = (gateway: string, attempt: string) => ({ params: Promise.resolve({ gateway, attempt }) });
  const request = (method: 'GET' | 'POST', path: string, body?: URLSearchParams) =>
    new Request(`http://internal${path}`, { method, headers: { host: 'demo.localhost:3003', 'x-forwarded-proto': 'http' }, body });

  it('[SF-PAY-010] a gateway posting its form back is sent on by redirect to the result page with only the known fields, and never reaches the API itself', async () => {
    const calls = fakeFetch(() => json(200, {}));
    const form = new URLSearchParams({ status: 'VALID', tran_id: 'pa_abc', val_id: 'v1', verify_sign: 'secret-looking', card_no: '4111' });
    const response = await returnPost(request('POST', '/pay/return/sslcommerz/pa_abc', form), context('sslcommerz', 'pa_abc'));
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://demo.localhost:3003/pay/result/sslcommerz/pa_abc?status=VALID&tran_id=pa_abc&val_id=v1');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(calls).toHaveLength(0);
  });

  it('[SF-PAY-011] a bKash link back is redirected the same way, and a bare return carries nothing', async () => {
    const link = await returnGet(request('GET', '/pay/return/bkash/pa_x?paymentID=TR1&status=success&junk=1'), context('bkash', 'pa_x'));
    expect(link.headers.get('location')).toBe('http://demo.localhost:3003/pay/result/bkash/pa_x?status=success&paymentID=TR1');
    const bare = await returnGet(request('GET', '/pay/return/bkash/pa_x'), context('bkash', 'pa_x'));
    expect(bare.headers.get('location')).toBe('http://demo.localhost:3003/pay/result/bkash/pa_x');
  });

  it('[SF-PAY-012] /api/pay/start signs for the host, tells the API which address the customer is on, and sends only documented fields', async () => {
    const calls = fakeFetch(() => json(200, { status: 'REDIRECT', redirect_url: 'https://gateway.test/pay/1' }));
    const response = await payStart(
      new Request('http://internal/api/pay/start', {
        method: 'POST',
        headers: { host: 'demo.localhost:3003', 'content-type': 'application/json', origin: 'http://demo.localhost:3003', 'x-forwarded-proto': 'http' },
        body: JSON.stringify({ order: 'W-1001', phone: '01712345678', gateway: 'sslcommerz', amount: '1' }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ redirect_url: 'https://gateway.test/pay/1' });
    expect(apiPath(calls[0])).toBe('/payments/start');
    expect(calls[0].headers['x-store-origin']).toBe('http://demo.localhost:3003');
    expect(calls[0].body).toEqual({ order: 'W-1001', phone: '01712345678', gateway: 'sslcommerz' });
  });

  it('[SF-PAY-013] /api/pay/start refuses another site, a bad body and an answer without a redirect', async () => {
    fakeFetch(() => json(200, { nothing: true }));
    const call = (body: unknown, origin = 'http://demo.localhost:3003') =>
      payStart(new Request('http://internal/api/pay/start', { method: 'POST', headers: { host: 'demo.localhost:3003', 'content-type': 'application/json', origin }, body: JSON.stringify(body) }));
    expect((await call({ order: 'W-1', phone: '01712345678', gateway: 'bkash' }, 'http://evil.test')).status).toBe(403);
    expect((await call({ order: 'x', phone: '01712345678', gateway: 'bkash' })).status).toBe(400);
    expect((await call({ order: 'W-1', phone: '01712345678', gateway: 'bkash' })).status).toBe(502);
  });
});

describe('checkout payment choice', () => {
  const stored = () => window.localStorage.setItem(CART_KEY, JSON.stringify([{ variant_id: 11, qty: 1, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'M' }]));
  const shop = () =>
    render(
      <CartProvider>
        <CartButton />
        <CheckoutView delivery={config.delivery} paymentMethods={methods} ordersEnabled contacts={[]} />
      </CartProvider>,
    );
  async function fillForm() {
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), '01712345678');
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
  }
  const place = () => screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
  const placed = (extra: object) => ({
    order_number: 'W-1042',
    status: 'PENDING',
    placed_at: '2026-01-01T00:00:00.000Z',
    lines: [{ variant_id: 11, product_name: 'Cotton Panjabi', variant_name: 'M', qty: 1, line_total: '1250.00' }],
    subtotal: '1250.00',
    discount: '0.00',
    delivery: '80.00',
    total: '1330.00',
    cod_amount: '0.00',
    replayed: false,
    ...extra,
  });
  function server(order: () => Response) {
    const calls = fakeFetch((call: Call) => (call.url === '/api/quote' ? json(200, quote()) : order()));
    return () => calls.filter((c) => c.url === '/api/orders').map((c) => c.body as Record<string, unknown>);
  }

  it('[SF-PAY-020] lists the shop\'s methods, shows a sandbox gateway as test mode, and sends the chosen gateway', async () => {
    stored();
    const sent = server(() => json(201, placed({ payment_method: 'ONLINE', payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/ABC', message: null } })));
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    shop();
    expect(screen.getByRole('radio', { name: 'Cash on delivery' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /bKash \(Send Money\)/ })).toBeTruthy();
    expect(screen.getByText('Test mode: no real money')).toBeTruthy();
    await fillForm();
    await userEvent.click(screen.getByRole('radio', { name: /Card, bKash, Nagad, banks/ }));
    await waitFor(() => expect(place().disabled).toBe(false), wait);
    await userEvent.click(place());
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://127.0.0.1:1/pay/ABC'), wait);
    expect(sent()[0]).toMatchObject({ payment_method: 'ONLINE', payment_gateway: 'sslcommerz' });
    expect(sent()[0]).not.toHaveProperty('payment_ref');
  });

  it('[SF-PAY-021] a manual method shows the shop\'s number, needs the transaction ID, and the success page says the shop will check it', async () => {
    stored();
    const sent = server(() => json(201, placed({ payment_method: 'MANUAL_BKASH', payment: null })));
    shop();
    await fillForm();
    await userEvent.click(screen.getByRole('radio', { name: /bKash \(Send Money\)/ }));
    expect(screen.getByText('01712345678')).toBeTruthy();
    expect(screen.getByText('Use Send Money')).toBeTruthy();
    await waitFor(() => expect(place().disabled).toBe(false), wait);
    await userEvent.click(place());
    expect(sent()).toHaveLength(0); // the transaction ID field is required by the browser
    await userEvent.type(screen.getByLabelText('Transaction ID'), '9A8B7C6D5E');
    await userEvent.click(place());
    expect(await screen.findByText('Thank you, your order is placed', {}, wait)).toBeTruthy();
    expect(sent()[0]).toMatchObject({ payment_method: 'MANUAL_BKASH', payment_ref: '9A8B7C6D5E' });
    expect(screen.getByText(/The shop will check your bKash payment of/)).toBeTruthy();
  });

  it('[SF-PAY-022] when the gateway could not start, the order is shown as placed with the reason and a Pay now button that asks for no more than the gateway', async () => {
    stored();
    const calls = fakeFetch((call: Call) => {
      if (call.url === '/api/quote') return json(200, quote());
      if (call.url === '/api/pay/start') return json(200, { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/RETRY' });
      return json(201, placed({ payment_method: 'ONLINE', payment: { status: 'FAILED', redirect_url: null, message: 'Wrong store ID or password.' } }));
    });
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    shop();
    await fillForm();
    await userEvent.click(screen.getByRole('radio', { name: /Card, bKash, Nagad, banks/ }));
    await waitFor(() => expect(place().disabled).toBe(false), wait);
    await userEvent.click(place());
    expect(await screen.findByText('Thank you, your order is placed', {}, wait)).toBeTruthy();
    expect(screen.getByText('Wrong store ID or password.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pay now' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://127.0.0.1:1/pay/RETRY'), wait);
    const start = calls.find((c) => c.url === '/api/pay/start')!;
    expect(start.body).toEqual({ order: 'W-1042', phone: '01712345678', gateway: 'sslcommerz' });
  });

  it('[SF-PAY-023] coming back from a payment page that died, the order page offers to pay again with each of the shop\'s gateways, without saying the payment failed to start', async () => {
    stored();
    const calls = fakeFetch((call: Call) => {
      if (call.url === '/api/quote') return json(200, quote());
      if (call.url === '/api/pay/start') return json(200, { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/AGAIN' });
      return json(201, placed({ payment_method: 'ONLINE', payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/ABC', message: null } }));
    });
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true });
    render(
      <CartProvider>
        <CartButton />
        <CheckoutView delivery={config.delivery} paymentMethods={[...methods, { method: 'ONLINE', gateway: 'bkash', label: 'bKash', instructions: null, test_mode: true }]} ordersEnabled contacts={[]} />
      </CartProvider>,
    );
    await fillForm();
    await userEvent.click(screen.getByRole('radio', { name: /^bKash(?! \(Send)/ }));
    await waitFor(() => expect(place().disabled).toBe(false), wait);
    await userEvent.click(place());
    expect(await screen.findByText(/Taking you to the payment page/, {}, wait)).toBeTruthy();
    expect(screen.queryByText('The payment did not start.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Pay with Card, bKash, Nagad, banks' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pay with bKash' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://127.0.0.1:1/pay/AGAIN'), wait);
    expect(calls.filter((c) => c.url === '/api/pay/start').map((c) => c.body)).toEqual([{ order: 'W-1042', phone: '01712345678', gateway: 'bkash' }]);
  });

  it('[SF-PAY-024] after Back from a payment page that died, the empty checkout names the order sent to the gateway and links to where it can be paid', async () => {
    stored();
    server(() => json(201, placed({ payment_method: 'ONLINE', payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/ABC', message: null } })));
    Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
    const first = shop();
    await fillForm();
    await userEvent.click(screen.getByRole('radio', { name: /Card, bKash, Nagad, banks/ }));
    await waitFor(() => expect(place().disabled).toBe(false), wait);
    await userEvent.click(place());
    expect(await screen.findByText(/Taking you to the payment page/, {}, wait)).toBeTruthy();
    // Back from the gateway loads the checkout afresh, with the cart already emptied
    first.unmount();
    shop();
    expect(screen.getByRole('link', { name: 'open it to pay' }).getAttribute('href')).toBe('/track?order=W-1042&phone=01712345678');
    expect(screen.getByText('W-1042')).toBeTruthy();
  });
});

describe('paying again while a payment is being checked', () => {
  const stored = () => window.localStorage.setItem(CART_KEY, JSON.stringify([{ variant_id: 11, qty: 1, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'M' }]));
  const shop = () =>
    render(
      <CartProvider>
        <CartButton />
        <CheckoutView delivery={config.delivery} paymentMethods={methods} ordersEnabled contacts={[]} />
      </CartProvider>,
    );
  const order = { order_number: 'W-1042', status: 'PENDING', placed_at: '2026-01-01T00:00:00.000Z', lines: [], subtotal: '1250.00', discount: '0.00', delivery: '80.00', total: '1330.00', cod_amount: '0.00', replayed: false, payment_method: 'ONLINE', payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/ABC', message: null } };
  async function placeIt() {
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), '01712345678');
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
    await userEvent.click(screen.getByRole('radio', { name: /Card, bKash, Nagad, banks/ }));
    const place = screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
    await waitFor(() => expect(place.disabled).toBe(false), wait);
    await userEvent.click(place);
  }

  it('[SF-PAY-046] the order-placed page hides its pay buttons when the browser brings it back and the payment is being checked, and so does the empty checkout', async () => {
    stored();
    let checking = false;
    const calls = fakeFetch((call: Call) => {
      if (call.url === '/api/quote') return json(200, quote());
      if (call.url === '/api/pay/state') return json(200, { checking });
      return json(201, order);
    });
    Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
    const first = shop();
    await placeIt();
    expect(await screen.findByRole('button', { name: 'Pay now' }, wait)).toBeTruthy();
    // Back from the gateway: the browser restores the page as it was
    checking = true;
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    fireEvent(window, restored);
    expect(await screen.findByText(/We are checking your payment\. Please do not pay again yet/, {}, wait)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pay now' })).toBeNull();
    expect(calls.filter((c) => c.url === '/api/pay/state').at(-1)!.body).toEqual({ order: 'W-1042', phone: '01712345678' });
    first.unmount();
    shop();
    expect(await screen.findByText(/please do not pay again yet/, {}, wait)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'open it to pay' })).toBeNull();
    expect(screen.getByRole('link', { name: 'See your order' }).getAttribute('href')).toBe('/track?order=W-1042&phone=01712345678');
  });

  it('[SF-PAY-047] /api/pay/state answers from order tracking for this host only, and refuses a bad body', async () => {
    const asked: string[] = [];
    fakeFetch((call) => {
      asked.push(apiPath(call));
      return json(200, { order_number: 'W-1042', payment_checking: true });
    });
    const post = (body: string, type = 'application/json') => payState(new Request('http://internal/api/pay/state', { method: 'POST', headers: { host: 'demo.localhost:3003', 'content-type': type }, body }));
    const answer = await post(JSON.stringify({ order: 'w-1042', phone: '+8801712345678' }));
    expect(await answer.json()).toEqual({ checking: true });
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(asked).toEqual(['/orders/track?order=W-1042&phone=01712345678']);
    expect((await post('nonsense')).status).toBe(400);
    expect((await post(JSON.stringify({ order: 'W-1' }))).status).toBe(400);
    expect((await post('x', 'text/plain')).status).toBe(415);
    expect((await post(JSON.stringify({ order: 'nope', phone: '01712345678' }))).status).toBe(404);
    expect(asked).toHaveLength(1);
  });
});

describe('the three newer gateways', () => {
  const online = (gateway: 'aamarpay' | 'shurjopay' | 'portwallet' | 'eps', label: string): PaymentMethodInfo => ({ method: 'ONLINE', gateway, label, instructions: null, test_mode: false });
  const many: PaymentMethodInfo[] = [
    { method: 'COD', instructions: null },
    { method: 'ONLINE', gateway: 'sslcommerz', label: 'SSLCommerz', instructions: null, test_mode: false },
    online('aamarpay', 'aamarPay'),
    online('shurjopay', 'ShurjoPay'),
    online('portwallet', 'PortWallet'),
    online('eps', 'EPS'),
  ];
  const stored = () => window.localStorage.setItem(CART_KEY, JSON.stringify([{ variant_id: 11, qty: 1, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'M' }]));
  const shop = () =>
    render(
      <CartProvider>
        <CartButton />
        <CheckoutView delivery={config.delivery} paymentMethods={many} ordersEnabled contacts={[]} />
      </CartProvider>,
    );
  const order = (extra: object) => ({ order_number: 'W-8', status: 'PENDING', placed_at: '2026-01-01T00:00:00.000Z', lines: [], subtotal: '1250.00', discount: '0.00', delivery: '80.00', total: '1330.00', cod_amount: '0.00', replayed: false, payment_method: 'ONLINE', ...extra });
  async function fillAndPick(label: string) {
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), '01712345678');
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
    await userEvent.click(screen.getByRole('radio', { name: label }));
    const place = screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
    await waitFor(() => expect(place.disabled).toBe(false), wait);
    await userEvent.click(place);
  }

  it('[SF-PAY-040] checkout lists aamarPay, ShurjoPay, PortWallet and EPS by the labels the shop set, and sends the one chosen', async () => {
    stored();
    const calls = fakeFetch((call: Call) => (call.url === '/api/quote' ? json(200, quote()) : json(201, order({ payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/X', message: null } }))));
    Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
    shop();
    for (const name of ['aamarPay', 'ShurjoPay', 'PortWallet', 'EPS']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    await fillAndPick('ShurjoPay');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orders')).toBe(true), wait);
    expect(calls.find((c) => c.url === '/api/orders')!.body).toMatchObject({ payment_method: 'ONLINE', payment_gateway: 'shurjopay' });
  });

  it('[SF-PAY-041] when the gateway could not start, the gateway the customer chose is offered first, each pay button naming its gateway and sending that one', async () => {
    stored();
    const calls = fakeFetch((call: Call) => {
      if (call.url === '/api/quote') return json(200, quote());
      if (call.url === '/api/pay/start') return json(200, { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/RETRY' });
      return json(201, order({ payment: { status: 'FAILED', redirect_url: null, message: 'PortWallet did not accept the request.' } }));
    });
    Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
    shop();
    await fillAndPick('PortWallet');
    expect(await screen.findByText('PortWallet did not accept the request.', {}, wait)).toBeTruthy();
    const offered = screen.getAllByRole('button', { name: /^Pay with / }).map((button) => button.textContent);
    expect(offered[0]).toBe('Pay with PortWallet');
    expect(offered).toHaveLength(5); // SSLCommerz and the four newer ones
    fireEvent.click(screen.getByRole('button', { name: 'Pay with PortWallet' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/pay/start')).toBe(true), wait);
    expect(calls.find((c) => c.url === '/api/pay/start')!.body).toEqual({ order: 'W-8', phone: '01712345678', gateway: 'portwallet' });
  });

  it('[SF-PAY-042] requests accept the new gateway names and a return passes on only the known fields of each gateway', () => {
    for (const gateway of ['aamarpay', 'shurjopay', 'portwallet', 'eps']) {
      expect(parsePaymentStart({ order: 'W-1', phone: '01712345678', gateway })).toMatchObject({ ok: true });
      expect(parseOrderRequest({ ...base, payment_method: 'ONLINE', payment_gateway: gateway })).toMatchObject({ ok: true });
    }
    expect(returnParams({ mer_txnid: 'pa_x', pay_status: 'Successful', pg_txnid: 'A1', order_id: 'NOK1', invoice_id: 'PW1', invoice: 'PW2', MerchantTransactionId: 'pa_y', EPSTransactionId: 'E1', Status: 'Success', ErrorCode: '', store_id: 'secret', card_number: '4111' })).toEqual({
      mer_txnid: 'pa_x',
      pay_status: 'Successful',
      pg_txnid: 'A1',
      order_id: 'NOK1',
      invoice_id: 'PW1',
      invoice: 'PW2',
      MerchantTransactionId: 'pa_y',
      EPSTransactionId: 'E1',
      Status: 'Success',
      ErrorCode: '',
    });
  });

  it("[SF-PAY-044] EPS's real return has stray spaces in its names and values and aamarPay's cancel carries only our marker: both are passed on clean", () => {
    const eps = Object.fromEntries(new URL('http://x/?Status=Success&MerchantTransactionId=pa_y&EPSTransactionId%20=%203265%20&%20ErrorCode=').searchParams);
    expect(returnParams(eps)).toEqual({ Status: 'Success', MerchantTransactionId: 'pa_y', EPSTransactionId: '3265', ErrorCode: '' });
    expect(returnParams({ aamarpay_result: 'cancel' })).toEqual({ aamarpay_result: 'cancel' });
  });

  it("[SF-PAY-043] ShurjoPay's GET return and aamarPay's POST return are sent on to the result page with only the known fields", async () => {
    const request = (method: string, path: string, form?: FormData) => new Request(`http://demo.localhost:3003${path}`, { method, body: form, headers: { host: 'demo.localhost:3003' } });
    const get = await returnGet(request('GET', '/pay/return/shurjopay/pa_abc?order_id=NOK1&junk=1'), { params: Promise.resolve({ gateway: 'shurjopay', attempt: 'pa_abc' }) });
    expect(get.headers.get('location')).toBe('http://demo.localhost:3003/pay/result/shurjopay/pa_abc?order_id=NOK1');
    const form = new FormData();
    form.set('mer_txnid', 'pa_abc');
    form.set('pay_status', 'Successful');
    form.set('store_id', 'aamarmockstore');
    const post = await returnPost(request('POST', '/pay/return/aamarpay/pa_abc', form), { params: Promise.resolve({ gateway: 'aamarpay', attempt: 'pa_abc' }) });
    const target = new URL(post.headers.get('location')!);
    expect(target.pathname).toBe('/pay/result/aamarpay/pa_abc');
    expect(Object.fromEntries(target.searchParams)).toEqual({ mer_txnid: 'pa_abc', pay_status: 'Successful' });
  });
});

describe('PayStation', () => {
  const paystation: PaymentMethodInfo = { method: 'ONLINE', gateway: 'paystation', label: 'PayStation', instructions: null, test_mode: false };
  const methodsWith: PaymentMethodInfo[] = [{ method: 'COD', instructions: null }, paystation];
  const stored = () => window.localStorage.setItem(CART_KEY, JSON.stringify([{ variant_id: 11, qty: 1, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'M' }]));

  it('[SF-PAY-050] checkout lists PayStation by the label the shop set and sends the gateway name paystation', async () => {
    stored();
    const calls = fakeFetch((call: Call) =>
      call.url === '/api/quote'
        ? json(200, quote())
        : json(201, { order_number: 'W-8', status: 'PENDING', placed_at: '2026-01-01T00:00:00.000Z', lines: [], subtotal: '1250.00', discount: '0.00', delivery: '80.00', total: '1330.00', cod_amount: '0.00', replayed: false, payment_method: 'ONLINE', payment: { status: 'REDIRECT', redirect_url: 'http://127.0.0.1:1/pay/X', message: null } }),
    );
    Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
    render(
      <CartProvider>
        <CartButton />
        <CheckoutView delivery={config.delivery} paymentMethods={methodsWith} ordersEnabled contacts={[]} />
      </CartProvider>,
    );
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), '01712345678');
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
    await userEvent.click(screen.getByRole('radio', { name: 'PayStation' }));
    const place = screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
    await waitFor(() => expect(place.disabled).toBe(false), wait);
    await userEvent.click(place);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orders')).toBe(true), wait);
    expect(calls.find((c) => c.url === '/api/orders')!.body).toMatchObject({ payment_method: 'ONLINE', payment_gateway: 'paystation' });
  });

  it("[SF-PAY-051] PayStation's return carries status, invoice_number and trx_id: a GET return passes on those and nothing else", async () => {
    expect(parsePaymentStart({ order: 'W-1', phone: '01712345678', gateway: 'paystation' })).toMatchObject({ ok: true });
    expect(returnParams({ status: 'canceled', invoice_number: 'pa_x', trx_id: 'PS1', password: 'secret', merchantId: '104-1' })).toEqual({ status: 'canceled', invoice_number: 'pa_x', trx_id: 'PS1' });
    const request = new Request('http://demo.localhost:3003/pay/return/paystation/pa_abc?status=success&invoice_number=pa_abc&trx_id=PS9&junk=1', { method: 'GET', headers: { host: 'demo.localhost:3003' } });
    const get = await returnGet(request, { params: Promise.resolve({ gateway: 'paystation', attempt: 'pa_abc' }) });
    expect(get.headers.get('location')).toBe('http://demo.localhost:3003/pay/result/paystation/pa_abc?status=success&invoice_number=pa_abc&trx_id=PS9');
  });
});
