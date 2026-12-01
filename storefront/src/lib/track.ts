import type { TrackResponse } from './contract';
import { publicMessage } from './errors';
import { normalizePhone } from './requests';
import { storeFetch } from './store-fetch';

export type TrackResult =
  | { kind: 'found'; order: TrackResponse }
  | { kind: 'refused'; message: string };

const NOT_FOUND = 'We could not find that order. Check the number and phone.';
const FAILED = 'We could not look up your order right now. Please try again in a moment.';
const ORDER_NUMBER = /^W-\d{1,9}$/i;

/**
 * Looks up one web order for the shop of the request (storefront-api.md 4.11). Never cached: the answer is for one
 * visitor. A number or phone that cannot be right is answered here without calling the API.
 */
export async function trackOrder(host: string, order: string, phone: string, clientIp: string | null): Promise<TrackResult> {
  const number = order.trim().toUpperCase();
  const mobile = normalizePhone(phone.trim());
  if (!ORDER_NUMBER.test(number) || !mobile) return { kind: 'refused', message: NOT_FOUND };
  try {
    const { status, body } = await storeFetch(host, `/orders/track?order=${encodeURIComponent(number)}&phone=${encodeURIComponent(mobile)}`, { clientIp });
    if (status === 200 && typeof (body as TrackResponse | null)?.order_number === 'string') return { kind: 'found', order: body as TrackResponse };
    if (status >= 400 && status < 500) return { kind: 'refused', message: publicMessage(status, body, NOT_FOUND) };
  } catch (error) {
    console.error(`order tracking failed: ${(error as Error).message}`);
  }
  return { kind: 'refused', message: FAILED };
}
