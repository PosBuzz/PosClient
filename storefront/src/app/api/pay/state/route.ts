import { clientIp } from '@/lib/client-ip';
import { env } from '@/lib/env';
import { parseHost } from '@/lib/host';
import { trackOrder } from '@/lib/track';

export const dynamic = 'force-dynamic';

const answer = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** `{ order, phone }` → `{ checking }`: whether paying again for the order is on hold. Same answer rules as order tracking. */
export async function POST(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  if (!visitor) return answer(404, { message: 'Shop not found.' });
  if (!request.headers.get('content-type')?.startsWith('application/json')) return answer(415, { message: 'Please reload the page and try again.' });
  const raw = await request.text();
  let input: { order?: unknown; phone?: unknown } | null = null;
  try {
    input = raw.length <= 500 ? JSON.parse(raw) : null;
  } catch {
    input = null;
  }
  if (typeof input?.order !== 'string' || typeof input.phone !== 'string') return answer(400, { message: 'Please reload the page and try again.' });
  const result = await trackOrder(visitor.host, input.order, input.phone, clientIp(request.headers, env().clientIpHeader));
  if (result.kind !== 'found') return answer(404, { message: result.message });
  return answer(200, { checking: result.order.payment_checking === true });
}
