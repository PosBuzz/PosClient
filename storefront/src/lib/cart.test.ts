import { describe, expect, it } from 'vitest';
import { addItem, countItems, parseCart, removeItem, setQty, type CartItem } from './cart';
import { normalizePhone, parseOrderRequest, parseQuoteRequest } from './requests';

const line = (variant_id: number, qty: number): CartItem => ({ variant_id, qty, slug: 's', name: 'n', variant: 'v' });

describe('cart', () => {
  it('[SF-CART-001] adds up to what can be ordered of the variant and says so', () => {
    expect(addItem([], line(1, 2), 5)).toMatchObject({ added: 2, reason: undefined, items: [{ qty: 2 }] });
    expect(addItem([line(1, 4)], line(1, 3), 5)).toMatchObject({ added: 1, reason: 'limit', items: [{ qty: 5 }] });
    expect(addItem([line(1, 5)], line(1, 1), 5)).toMatchObject({ added: 0, reason: 'limit' });
    expect(addItem([], line(1, 1), 0)).toMatchObject({ added: 0, items: [] });
    expect(addItem([line(1, 98)], line(1, 5), 200).items[0].qty).toBe(99);
  });
  it('[SF-CART-002] holds 30 lines', () => {
    const full = Array.from({ length: 30 }, (_, index) => line(index + 1, 1));
    expect(addItem(full, line(31, 1), 5)).toMatchObject({ added: 0, reason: 'full' });
    expect(addItem(full, line(1, 1), 5).added).toBe(1);
  });
  it('[SF-CART-003] changes, removes and counts', () => {
    const items = [line(1, 2), line(2, 3)];
    expect(setQty(items, 1, 0)[0].qty).toBe(1);
    expect(setQty(items, 1, 500)[0].qty).toBe(99);
    expect(removeItem(items, 1)).toEqual([line(2, 3)]);
    expect(countItems(items)).toBe(5);
  });
  it('[SF-CART-004] only well-formed lines come back from storage', () => {
    expect(parseCart('not json')).toEqual([]);
    expect(parseCart('{"a":1}')).toEqual([]);
    expect(parseCart(null)).toEqual([]);
    const stored = [line(1, 2), line(1, 3), { variant_id: 0, qty: 1 }, { variant_id: 2, qty: -1 }, null, { variant_id: 3, qty: 400, price: '1' }];
    expect(parseCart(JSON.stringify(stored))).toEqual([line(1, 2), { variant_id: 3, qty: 99, slug: '', name: 'Item', variant: '' }]);
  });
});

describe('what reaches the API', () => {
  it('[SF-REQ-001] a quote carries only documented fields', () => {
    const parsed = parseQuoteRequest({
      items: [{ variant_id: 1, qty: 2, unit_price: '1.00', name: 'x' }],
      area: 'OUTSIDE_DHAKA',
      phone: ' 01712345678 ',
      total: '1.00',
      discount: '999',
    });
    expect(parsed).toEqual({ ok: true, value: { items: [{ variant_id: 1, qty: 2 }], area: 'OUTSIDE_DHAKA', phone: '01712345678' } });
    expect(parseQuoteRequest({ items: [{ variant_id: 1, qty: 1 }], promo_code: ' EID ' })).toMatchObject({ value: { promo_code: 'EID' } });
  });
  it.each([
    {},
    { items: [] },
    { items: Array.from({ length: 31 }, () => ({ variant_id: 1, qty: 1 })) },
    { items: [{ variant_id: 1, qty: 100 }] },
    { items: [{ variant_id: 1.5, qty: 1 }] },
    { items: [{ variant_id: '1', qty: 1 }] },
    { items: [{ variant_id: 1, qty: 1 }], area: 'CHITTAGONG' },
    null,
  ])('[SF-REQ-002] refuses %j', (body) => expect(parseQuoteRequest(body).ok).toBe(false));
  it('[SF-REQ-003] accepts the three ways of writing a Bangladesh mobile', () => {
    for (const raw of ['01712345678', '+8801712345678', '8801712345678', '01712-345 678']) expect(normalizePhone(raw)).toBe('01712345678');
    for (const raw of ['12345', '01212345678', '017123456789', '']) expect(normalizePhone(raw)).toBeNull();
  });

  const order = {
    idempotency_key: 'k'.repeat(32),
    items: [{ variant_id: 1, qty: 1 }],
    customer: { name: 'Rahima', phone: '+8801712345678', email: '' },
    address: { line: 'House 5, Road 2', area: 'INSIDE_DHAKA', district: '', note: ' ring ' },
    consent: { terms: true },
    total: '1.00',
  };
  it('[SF-REQ-004] an order is rebuilt as the contract describes it, cash on delivery', () => {
    expect(parseOrderRequest(order)).toEqual({
      ok: true,
      value: {
        idempotency_key: 'k'.repeat(32),
        items: [{ variant_id: 1, qty: 1 }],
        customer: { name: 'Rahima', phone: '01712345678' },
        address: { line: 'House 5, Road 2', area: 'INSIDE_DHAKA', note: 'ring' },
        payment_method: 'COD',
        consent: { terms: true, marketing: false },
      },
    });
  });
  it('[SF-REQ-060] a promo code on an order is trimmed, cut to 40 characters and sent; none is sent when empty', () => {
    const withCode = parseOrderRequest({ ...order, promo_code: `  EID10${'x'.repeat(60)} ` });
    expect(withCode).toMatchObject({ ok: true, value: { promo_code: `EID10${'x'.repeat(35)}` } });
    for (const empty of ['', '   ', undefined]) {
      const parsed = parseOrderRequest({ ...order, promo_code: empty });
      expect(parsed.ok && 'promo_code' in parsed.value).toBe(false);
    }
  });
  it.each([
    [{ idempotency_key: 'short' }, 'reload'],
    [{ items: [] }, 'cart'],
    [{ customer: { name: 'R', phone: '01712345678' } }, 'name'],
    [{ customer: { name: 'Rahima', phone: '123' } }, 'mobile'],
    [{ customer: { name: 'Rahima', phone: '01712345678', email: 'x@y' } }, 'email'],
    [{ address: { line: 'a', area: 'INSIDE_DHAKA' } }, 'address'],
    [{ address: { line: 'House 5, Road 2', area: 'MARS' } }, 'Dhaka'],
    [{ consent: { terms: false } }, 'agree'],
  ])('[SF-REQ-005] refuses an order with %j', (change, word) => {
    const parsed = parseOrderRequest({ ...order, ...change });
    expect(parsed.ok).toBe(false);
    expect(parsed).toMatchObject({ message: expect.stringContaining(word) });
  });
  it('[SF-CART-060] a variant sold by weight takes steps of 0.5, keeps three decimals and never goes below one step', () => {
    const rice: CartItem = { ...line(7, 1.5), step: 0.5 };
    expect(addItem([], rice, 20)).toMatchObject({ added: 1.5, items: [{ qty: 1.5, step: 0.5 }] });
    expect(addItem([rice], { ...rice, qty: 0.5 }, 20).items[0].qty).toBe(2);
    expect(addItem([rice], { ...rice, qty: 30 }, 20)).toMatchObject({ added: 18.5, reason: 'limit' });
    expect(setQty([rice], 7, 0.25)[0].qty).toBe(0.5);
    expect(setQty([rice], 7, 2.3456)[0].qty).toBe(2.346);
    // a whole-number variant still floors
    expect(setQty([line(1, 2)], 1, 2.7)[0].qty).toBe(2);
  });

  it('[SF-CART-061] a stored fractional line survives only when its step says it may', () => {
    const stored = [{ ...line(7, 1.5), step: 0.5 }, line(8, 1.5)];
    expect(parseCart(JSON.stringify(stored))).toEqual([{ ...line(7, 1.5), step: 0.5 }]);
  });
  it('[SF-REQ-061] a quote may ask for up to three decimals (the server decides if the unit allows them), no more', () => {
    expect(parseQuoteRequest({ items: [{ variant_id: 1, qty: 1.5 }] }).ok).toBe(true);
    expect(parseQuoteRequest({ items: [{ variant_id: 1, qty: 0.001 }] }).ok).toBe(true);
    expect(parseQuoteRequest({ items: [{ variant_id: 1, qty: 1.5555 }] }).ok).toBe(false);
    expect(parseQuoteRequest({ items: [{ variant_id: 1, qty: 0 }] }).ok).toBe(false);
  });
});
