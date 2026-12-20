import { PAYMENT_GATEWAYS, TRACKING_FIELDS, type DeliveryArea, OrderRequest, PaymentGateway, PaymentMethod, PaymentReturnRequest, PaymentStartRequest, QuoteRequest } from './contract';

/**
 * What the browser sends to our route handlers, rebuilt field by field: only the documented fields reach the API (it refuses
 * anything else), and a price sent by a browser goes nowhere.
 */
export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const fail = (message: string) => ({ ok: false as const, message });

const AREAS: DeliveryArea[] = ['INSIDE_DHAKA', 'OUTSIDE_DHAKA'];
const METHODS: PaymentMethod[] = ['COD', 'MANUAL_BKASH', 'MANUAL_NAGAD', 'ONLINE'];
const GATEWAYS: readonly PaymentGateway[] = PAYMENT_GATEWAYS;
const PAYMENT_REF = /^[A-Za-z0-9]{6,20}$/;

function parseItems(value: unknown): QuoteRequest['items'] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 30) return null;
  const items = value.map((entry) => ({ variant_id: object(entry).variant_id, qty: object(entry).qty }));
  const valid = items.every(
    (item) =>
      Number.isInteger(item.variant_id) &&
      (item.variant_id as number) >= 1 &&
      (item.variant_id as number) <= 2147483647 &&
      Number.isFinite(item.qty) &&
      (item.qty as number) >= 0.001 &&
      (item.qty as number) <= 99 &&
      // whole numbers, or up to three decimals (the server decides whether the unit allows them)
      Math.abs(Math.round((item.qty as number) * 1000) - (item.qty as number) * 1000) < 1e-6,
  );
  return valid ? (items as QuoteRequest['items']) : null;
}

export function parseQuoteRequest(body: unknown): Parsed<QuoteRequest> {
  const input = object(body);
  const items = parseItems(input.items);
  if (!items) return fail('Your cart could not be read. A cart holds up to 30 items, up to 99 of each.');
  const value: QuoteRequest = { items };
  if (input.area !== undefined) {
    if (!AREAS.includes(input.area as DeliveryArea)) return fail('Choose inside or outside Dhaka.');
    value.area = input.area as DeliveryArea;
  }
  const promo = text(input.promo_code);
  if (promo) value.promo_code = promo.slice(0, 40);
  const phone = text(input.phone);
  if (phone) value.phone = phone.slice(0, 20);
  return { ok: true, value };
}

/** Bangladesh mobile as the contract accepts it: 01XXXXXXXXX, 8801… or +8801…; spaces and hyphens are forgiven */
export function normalizePhone(value: string): string | null {
  const digits = value.replace(/[\s-]/g, '').replace(/^\+?88(?=01)/, '');
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

export function parseOrderRequest(body: unknown): Parsed<OrderRequest> {
  const input = object(body);
  const key = text(input.idempotency_key);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return fail('Please reload the page and try again.');
  const items = parseItems(input.items);
  if (!items) return fail('Your cart could not be read.');

  const customer = object(input.customer);
  const name = text(customer.name);
  if (name.length < 2 || name.length > 100) return fail('Enter your name.');
  const phone = normalizePhone(text(customer.phone));
  if (!phone) return fail('Enter a Bangladesh mobile number, for example 01712345678.');
  const email = text(customer.email);
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return fail('Check the email address.');

  const address = object(input.address);
  const line = text(address.line);
  if (line.length < 5 || line.length > 300) return fail('Enter your delivery address.');
  if (!AREAS.includes(address.area as DeliveryArea)) return fail('Choose inside or outside Dhaka.');
  const district = text(address.district).slice(0, 60);
  const note = text(address.note).slice(0, 300);

  const consent = object(input.consent);
  if (consent.terms !== true) return fail('Please agree to the order terms.');

  // Absent means cash on delivery, as before payments existed
  const method = (input.payment_method === undefined ? 'COD' : input.payment_method) as PaymentMethod;
  if (!METHODS.includes(method)) return fail('Choose how you will pay.');
  const gateway = input.payment_gateway as PaymentGateway | undefined;
  if (method === 'ONLINE' && !GATEWAYS.includes(gateway as PaymentGateway)) return fail('Choose a payment method.');
  const reference = text(input.payment_ref);
  if ((method === 'MANUAL_BKASH' || method === 'MANUAL_NAGAD') && !PAYMENT_REF.test(reference)) {
    return fail('Enter the transaction ID from bKash or Nagad (6 to 20 letters and numbers).');
  }

  const promo = text(input.promo_code).slice(0, 40);

  const given = object(input.tracking);
  const tracking: NonNullable<OrderRequest['tracking']> = {};
  for (const field of TRACKING_FIELDS) {
    // Cut to the API's own limits, so a long ad link never refuses an order
    const value = text(given[field]).slice(0, field.startsWith('utm_') ? (field === 'utm_source' || field === 'utm_medium' ? 100 : 150) : 300);
    if (value) tracking[field] = value;
  }

  return {
    ok: true,
    value: {
      idempotency_key: key,
      items,
      customer: { name, phone, ...(email ? { email } : {}) },
      address: { line, area: address.area as DeliveryArea, ...(district ? { district } : {}), ...(note ? { note } : {}) },
      payment_method: method,
      ...(promo ? { promo_code: promo } : {}),
      ...(method === 'ONLINE' ? { payment_gateway: gateway } : {}),
      ...(method === 'MANUAL_BKASH' || method === 'MANUAL_NAGAD' ? { payment_ref: reference } : {}),
      consent: { terms: true, marketing: consent.marketing === true, ...(consent.tracking === true ? { tracking: true } : {}) },
      ...(Object.keys(tracking).length ? { tracking } : {}),
    },
  };
}

export function parsePaymentStart(body: unknown): Parsed<PaymentStartRequest> {
  const input = object(body);
  const order = text(input.order).toUpperCase();
  if (!/^W-\d{1,9}$/.test(order)) return fail('Enter your order number, like W-1001.');
  const phone = normalizePhone(text(input.phone));
  if (!phone) return fail('Enter the mobile number you ordered with, for example 01712345678.');
  if (!GATEWAYS.includes(input.gateway as PaymentGateway)) return fail('Choose a payment method.');
  return { ok: true, value: { order, phone, gateway: input.gateway as PaymentGateway } };
}

/** What a gateway's return may carry that we pass on to be checked (the server asks the gateway, so none of it is believed) */
// SSLCommerz: status, tran_id, val_id. bKash: paymentID. aamarPay: mer_txnid, pg_txnid, pay_status (and our own aamarpay_result on the cancel address). ShurjoPay: order_id. PortWallet: invoice_id, invoice, status. EPS: MerchantTransactionId, EPSTransactionId, Status, ErrorCode
const RETURN_KEYS = ['status', 'tran_id', 'val_id', 'amount', 'bank_tran_id', 'paymentID', 'mer_txnid', 'pg_txnid', 'pay_status', 'aamarpay_result', 'order_id', 'invoice_id', 'invoice', 'MerchantTransactionId', 'EPSTransactionId', 'Status', 'ErrorCode', 'invoice_number', 'trx_id'];
export function returnParams(source: Record<string, unknown>): PaymentReturnRequest['params'] {
  // EPS's return has stray spaces in its names and values ("EPSTransactionId%20=%20123%20&%20ErrorCode=")
  const clean = new Map(Object.entries(source).map(([key, value]) => [key.trim(), typeof value === 'string' ? value.trim() : value]));
  const out: Record<string, string> = {};
  for (const key of RETURN_KEYS) {
    const value = clean.get(key);
    if (typeof value === 'string' && value.length <= 300) out[key] = value;
  }
  return out;
}
