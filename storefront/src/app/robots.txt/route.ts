import { getResolved } from '@/lib/api';
import { env } from '@/lib/env';
import { originOf, parseHost } from '@/lib/host';
import { robotsTxt } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  if (!visitor) return new Response('Not found', { status: 404 });
  const { noindex } = env();
  let indexable = true;
  if (!noindex) {
    try {
      indexable = (await getResolved(visitor.host))?.seo?.indexable !== false;
    } catch {
      // A search engine treats 503 as "ask again later", which is right while we cannot tell
      return new Response('Unavailable', { status: 503, headers: { 'retry-after': '60' } });
    }
  }
  return new Response(robotsTxt(originOf(visitor.host, visitor.port), noindex, indexable), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
