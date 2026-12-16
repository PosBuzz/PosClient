import { getConfig, getResolved } from '@/lib/api';
import { parseHost } from '@/lib/host';
import { shopIcon } from '@/lib/icon';
import { buildSite } from '@/lib/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  const [resolved, config] = visitor ? await Promise.all([getResolved(visitor.host), getConfig(visitor.host)]) : [null, null];
  if (!resolved || !config) return new Response('Not found', { status: 404 });
  const { name, theme } = buildSite(resolved, config);
  return new Response(shopIcon(name, theme.primary, theme.onPrimary), {
    headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' },
  });
}
