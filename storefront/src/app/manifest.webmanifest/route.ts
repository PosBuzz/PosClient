import { getConfig, getResolved } from '@/lib/api';
import { parseHost } from '@/lib/host';
import { buildSite } from '@/lib/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  const [resolved, config] = visitor ? await Promise.all([getResolved(visitor.host), getConfig(visitor.host)]) : [null, null];
  if (!resolved || !config) return new Response('Not found', { status: 404 });
  const site = buildSite(resolved, config);
  return Response.json(
    {
      name: site.name,
      short_name: Array.from(site.name).slice(0, 12).join(''),
      start_url: '/',
      display: 'browser',
      background_color: '#ffffff',
      theme_color: site.theme.primary,
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
    },
    { headers: { 'content-type': 'application/manifest+json' } },
  );
}
