import { forgetHost } from '@/lib/cache';
import { env } from '@/lib/env';
import { verifySignedHost } from '@/lib/sign';

export const dynamic = 'force-dynamic';

/**
 * The API calls this after a publish or a domain change, so the next visitor sees it at once (PLAN 10). Only a call signed
 * with the shared secret is believed, and all it can do is make us read one host's answers again.
 */
export function POST(request: Request) {
  const host = verifySignedHost(request.headers, env().secret);
  if (!host) return Response.json({ message: 'Not allowed.' }, { status: 403, headers: { 'cache-control': 'no-store' } });
  forgetHost(host);
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
