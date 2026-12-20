// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CartButton } from '@/components/CartButton';
import { CartProvider } from '@/components/CartProvider';
import { CheckoutView, type CheckoutProps } from '@/components/CheckoutView';
import { ProductView } from '@/components/ProductView';
import { CART_KEY } from '@/lib/cart-store';
import type { QuoteResponse } from '@/lib/contract';
import { config, fakeFetch, json, product, quote, type Call } from './fixtures';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {} }) }));

const stored = () => JSON.parse(window.localStorage.getItem(CART_KEY) ?? '[]');
const fill = (items: Array<{ variant_id: number; qty: number; name?: string }>) =>
  window.localStorage.setItem(CART_KEY, JSON.stringify(items.map((item) => ({ slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'M', ...item }))));

const shop = (children: React.ReactNode) =>
  render(
    <CartProvider>
      <CartButton />
      {children}
    </CartProvider>,
  );

const checkout = (props: Partial<CheckoutProps> = {}) =>
  shop(
    <CheckoutView delivery={config.delivery} paymentMethods={[{ method: 'COD', instructions: 'Keep the exact amount.' }]} ordersEnabled={false} contacts={[{ label: 'WhatsApp', href: 'https://wa.me/1' }]} {...props} />,
  );

const quotes = (answer: QuoteResponse = quote()) => fakeFetch(() => json(200, answer));
const summary = () => screen.getByRole('complementary', { name: 'Order summary' });
const wait = { timeout: 3000 };

describe('product view', () => {
  it('[SF-VIEW-001] shows the stock label of the chosen option and never the per-order cap', async () => {
    shop(<ProductView product={product} askLinks={[]} />);
    expect(screen.getByText('In stock')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'L' }));
    expect(screen.getByText('Only 2 left')).toBeTruthy();
    expect(screen.getByText('৳1,350')).toBeTruthy();
    expect(document.body.textContent).not.toContain('20');
  });
  it('[SF-VIEW-002] adds the chosen option up to what can be ordered, then says so', async () => {
    quotes();
    shop(<ProductView product={product} askLinks={[]} />);
    await userEvent.click(screen.getByRole('radio', { name: 'L' }));
    const plus = screen.getByRole('button', { name: 'Increase quantity' });
    await userEvent.click(plus);
    expect((plus as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(stored()).toEqual([{ variant_id: 12, qty: 2, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: 'L' }]);
    const drawer = screen.getByRole('dialog', { name: 'Your cart' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(screen.getByText('Your cart already has as many as can be ordered.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stored()[0].qty).toBe(2);
  });
  it('[SF-VIEW-010] something sold by weight steps by half a kilo, is added with its step and is never below one step', async () => {
    const rice = { ...product, has_variants: false, variants: [{ ...product.variants[0], id: 21, name: 'Rice', qty_step: 0.5 }] };
    quotes();
    shop(<ProductView product={rice} askLinks={[]} />);
    const minus = screen.getByRole('button', { name: 'Decrease quantity' }) as HTMLButtonElement;
    expect(minus.disabled).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    expect(screen.getByRole('group', { name: /Quantity of/ }).textContent).toContain('1.5');
    await userEvent.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(stored()).toEqual([{ variant_id: 21, qty: 1.5, step: 0.5, slug: 'cotton-panjabi', name: 'Cotton Panjabi', variant: '' }]);
  });
  it('[SF-VIEW-003] a sold-out option cannot be added', async () => {
    shop(<ProductView product={product} askLinks={[{ label: 'Ask for size on WhatsApp', href: 'https://wa.me/1' }]} />);
    await userEvent.click(screen.getByRole('radio', { name: /XL/ }));
    expect((screen.getByRole('button', { name: 'Out of stock' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Ask for size on WhatsApp' })).toBeTruthy();
  });
});

describe('promo code', () => {
  const box = () => screen.getByRole('textbox', { name: 'Promo code' }) as HTMLInputElement;
  const asked = (calls: Call[]) => calls.filter((call) => call.url === '/api/quote').map((call) => call.body as { promo_code?: string });

  it('[SF-PROMO-001] a typed code is sent in capitals with the cart, shown as applied when the server says so, and removed again', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    const calls = fakeFetch((call: Call) => json(200, quote((call.body as { promo_code?: string }).promo_code ? { promo_code: 'SAVE10', discount: '100.00', discount_label: 'Eid offer' } : {})));
    checkout({ ordersEnabled: true });
    await waitFor(() => expect(within(summary()).getByText('৳2,705')).toBeTruthy(), wait);
    expect(screen.getByRole('button', { name: 'Apply' }).hasAttribute('disabled')).toBe(true);
    await userEvent.type(box(), 'save10');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(within(summary()).getByTestId('promo-applied').textContent).toContain('SAVE10 applied'), wait);
    expect(asked(calls).at(-1)).toMatchObject({ promo_code: 'SAVE10' });
    expect(within(summary()).getByText('Eid offer')).toBeTruthy();
    await userEvent.click(within(summary()).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(box().value).toBe(''), wait);
    await waitFor(() => expect(asked(calls).at(-1)).not.toHaveProperty('promo_code'), wait);
  });

  it('[SF-PROMO-002] a code the server does not apply says so, and the order carries the code', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    const calls = fakeFetch((call: Call) =>
      call.url === '/api/quote' ? json(200, quote({ messages: [{ kind: 'warning', text: 'That promo code is not valid.' }] })) : json(400, { message: 'That promo code is not valid. Remove the code to place the order.' }),
    );
    checkout({ ordersEnabled: true });
    await userEvent.type(box(), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(within(summary()).getByTestId('promo-applied').textContent).toContain('could not be used'), wait);
    expect(within(summary()).getByText('That promo code is not valid.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), '01712345678');
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
    const place = screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
    await waitFor(() => expect(place.disabled).toBe(false), wait);
    await userEvent.click(place);
    expect(await screen.findByText('That promo code is not valid. Remove the code to place the order.')).toBeTruthy();
    expect(calls.find((call) => call.url === '/api/orders')?.body).toMatchObject({ promo_code: 'NOPE' });
  });
});

describe('quote', () => {
  it('[SF-CHECK-001] asks with ids, quantities and area only, and shows the server\'s totals as sent', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    const calls = quotes();
    checkout();
    await waitFor(() => expect(within(summary()).getByText('৳2,705')).toBeTruthy(), wait);
    expect(calls[0]).toMatchObject({ url: '/api/quote', body: { items: [{ variant_id: 11, qty: 2 }], area: 'INSIDE_DHAKA' } });
    expect(Object.keys(calls[0].body as object)).toEqual(['items', 'area']);
    // line_total includes tax: shown as it came, not 2 × ৳1,250
    expect(within(screen.getByRole('region', { name: 'Items' })).getByText('৳2,625')).toBeTruthy();
    expect(screen.queryByText('৳2,500')).toBeNull();
    expect(screen.getByText('Item totals include ৳125 tax.')).toBeTruthy();

    await userEvent.click(screen.getByRole('radio', { name: /Outside Dhaka/ }));
    await waitFor(() => expect(calls.at(-1)?.body).toMatchObject({ area: 'OUTSIDE_DHAKA' }), wait);
  });
  it('[SF-CHECK-002] an unavailable line shows the server message and can be reduced to what is left', async () => {
    fill([{ variant_id: 11, qty: 9 }]);
    const calls = fakeFetch((call: Call) => {
      const qty = (call.body as { items: Array<{ qty: number }> }).items[0].qty;
      const line = { ...quote().lines[0], qty, available: qty <= 2, max_qty: 2 };
      return json(200, quote({ lines: [line], can_order: qty <= 2, messages: qty > 2 ? [{ kind: 'error', text: 'Only 2 left of Cotton Panjabi (M).', variant_id: 11 }] : [] }));
    });
    checkout();
    expect(await screen.findByText('Only 2 left of Cotton Panjabi (M).', {}, wait)).toBeTruthy();
    expect(screen.getByText('Please fix the items above before ordering.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Update quantity' }));
    await waitFor(() => expect(screen.queryByText('Please fix the items above before ordering.')).toBeNull(), wait);
    await waitFor(() => expect(calls.at(-1)?.body).toMatchObject({ items: [{ variant_id: 11, qty: 2 }] }), wait);
    expect(stored()[0].qty).toBe(2);
  });
  it('[SF-CHECK-003] a cart the server cannot price keeps its lines so they can be removed', async () => {
    fill([{ variant_id: 99, qty: 1, name: 'Removed thing' }]);
    fakeFetch(() => json(400, { message: 'One of the items is no longer available.' }));
    checkout();
    expect(await screen.findByText('One of the items is no longer available.', {}, wait)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remove Removed thing' }));
    expect(screen.getByText('Your cart is empty.')).toBeTruthy();
    expect(stored()).toEqual([]);
  });
  it('[SF-CHECK-004] a failed price can be tried again, and rapid changes are asked once', async () => {
    fill([{ variant_id: 11, qty: 1 }]);
    let fail = true;
    const calls = fakeFetch(() => {
      if (fail) throw new Error('offline');
      return json(200, quote());
    });
    checkout();
    expect(await screen.findByText('We could not price your cart. Please try again.', {}, wait)).toBeTruthy();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(summary()).getByText('৳2,705')).toBeTruthy(), wait);
    const before = calls.length;
    const plus = screen.getByRole('button', { name: 'Increase quantity' });
    // Clicks a little apart, as a person taps: still one question
    for (let tap = 0; tap < 3; tap++) {
      fireEvent.click(plus);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    // While the new price is on its way the old total is not presented as current
    expect(within(summary()).queryByText('৳2,705')).toBeNull();
    await waitFor(() => expect(calls.length).toBe(before + 1), wait);
    expect(calls.at(-1)?.body).toMatchObject({ items: [{ variant_id: 11, qty: 4 }] });
  });
});

describe('checkout while ordering is closed', () => {
  it('[SF-CHECK-005] says so, offers the shop\'s chat and collects no personal details', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    quotes();
    checkout();
    expect(screen.getByText('Online ordering is not open yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('button', { name: /Place order/ })).toBeNull();
  });
});

describe('order form', () => {
  async function fillForm(phone = '01712 345678') {
    await userEvent.type(screen.getByLabelText('Name'), 'Rahima');
    await userEvent.type(screen.getByLabelText('Mobile number'), phone);
    await userEvent.type(screen.getByLabelText('Address'), 'House 5, Road 2');
    await userEvent.click(screen.getByLabelText(/I agree/));
  }
  const place = () => screen.getByRole('button', { name: /Place order/ }) as HTMLButtonElement;
  const ready = () => waitFor(() => expect(place().disabled).toBe(false), wait);

  function server(order: () => Response) {
    const calls = fakeFetch((call: Call) => (call.url === '/api/quote' ? json(200, quote()) : order()));
    return { calls, orders: () => calls.filter((call) => call.url === '/api/orders').map((call) => call.body as { idempotency_key: string }) };
  }

  it('[SF-ORDER-005] shows success only with an order number, and keeps the cart and key on failure', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    let answer = () => json(404, { message: 'We could not place your order. Please try again or contact the shop.' });
    const { orders } = server(() => answer());
    checkout({ ordersEnabled: true });
    await fillForm();
    await ready();
    await userEvent.click(place());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(stored()).toHaveLength(1);
    answer = () => json(200, { ok: true });
    await userEvent.click(place());
    await waitFor(() => expect(orders()).toHaveLength(2), wait);
    expect(screen.queryByText('Thank you, your order is placed')).toBeNull();
    expect(stored()).toHaveLength(1);
    answer = () =>
      json(201, {
        order_number: 'W-1042',
        status: 'PENDING',
        placed_at: '2026-01-01T00:00:00.000Z',
        lines: [{ variant_id: 11, product_name: 'Cotton Panjabi', variant_name: 'M', qty: 2, line_total: '2625.00' }],
        subtotal: '2625.00',
        discount: '0.00',
        delivery: '80.00',
        total: '2705.00',
        cod_amount: '2705.00',
        replayed: false,
      });
    await userEvent.click(place());
    expect(await screen.findByText('Thank you, your order is placed', {}, wait)).toBeTruthy();
    expect(screen.getByText('W-1042')).toBeTruthy();
    expect(screen.getByText(/2 × Cotton Panjabi/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Track this order' }).getAttribute('href')).toBe('/track?order=W-1042&phone=01712345678');
    expect(stored()).toEqual([]);
    const keys = orders().map((body) => body.idempotency_key);
    expect(new Set(keys).size).toBe(1);
    expect(orders()[0]).toMatchObject({ customer: { phone: '01712345678' }, payment_method: 'COD', consent: { terms: true, marketing: false } });
  });
  it('[SF-ORDER-006] a changed order is a new attempt, and a stock conflict re-prices the cart', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    const { calls, orders } = server(() => json(409, { message: 'Only 1 left of Cotton Panjabi (M). Please update your cart.' }));
    checkout({ ordersEnabled: true });
    await fillForm();
    await ready();
    const priced = () => calls.filter((call) => call.url === '/api/quote').length;
    const before = priced();
    await userEvent.click(place());
    expect(await screen.findByText('Only 1 left of Cotton Panjabi (M). Please update your cart.')).toBeTruthy();
    await waitFor(() => expect(priced()).toBeGreaterThan(before), wait);
    await userEvent.type(screen.getByLabelText('Note for the shop (optional)'), 'ring');
    await ready();
    await userEvent.click(place());
    await waitFor(() => expect(orders()).toHaveLength(2), wait);
    expect(orders()[0].idempotency_key).not.toBe(orders()[1].idempotency_key);
  });
  it('[SF-ORDER-007] a bad phone number is caught before anything is sent; the phone re-prices when complete', async () => {
    fill([{ variant_id: 11, qty: 2 }]);
    const { calls, orders } = server(() => json(201, {}));
    checkout({ ordersEnabled: true });
    await fillForm('12345');
    await ready();
    await userEvent.click(place());
    expect(screen.getByRole('alert').textContent).toContain('Bangladesh mobile number');
    expect(orders()).toHaveLength(0);
    const phone = screen.getByLabelText('Mobile number');
    await userEvent.clear(phone);
    await userEvent.type(phone, '01712345678');
    fireEvent.blur(phone);
    await waitFor(() => expect(calls.at(-1)?.body).toMatchObject({ phone: '01712345678' }), wait);
  });
});
