import { env } from '@/lib/env';
import { forwardPost, isOrderResponse } from '@/lib/forward';
import { parseOrderRequest } from '@/lib/requests';

export const dynamic = 'force-dynamic';

const FAILED = 'We could not place your order. Please try again or contact the shop.';

/** Passes an order on to the API (storefront-api.md 4.10). Off until the backend has the route (Step 5c-2). */
export async function POST(request: Request) {
  if (!env().ordersEnabled) {
    return Response.json({ message: 'Online ordering is not open yet.' }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  return forwardPost(request, { path: '/orders', parse: parseOrderRequest, accept: isOrderResponse, fallback: FAILED });
}
