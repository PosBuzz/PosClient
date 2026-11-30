import { env } from '@/lib/env';
import { originOf, parseHost } from '@/lib/host';
import { robotsTxt } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  if (!visitor) return new Response('Not found', { status: 404 });
  return new Response(robotsTxt(originOf(visitor.host, visitor.port), env().noindex), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
