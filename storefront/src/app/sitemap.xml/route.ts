import { getConfig, getResolved, getSitemapData } from '@/lib/api';
import { env } from '@/lib/env';
import { originOf, parseHost } from '@/lib/host';
import { sitemapXml } from '@/lib/seo';
import { buildSite } from '@/lib/site';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const visitor = parseHost(request.headers.get('host'));
  if (!visitor || env().noindex) return new Response('Not found', { status: 404 });
  const [resolved, config] = await Promise.all([getResolved(visitor.host), getConfig(visitor.host)]);
  if (!resolved || !config || resolved.status !== 'LIVE' || resolved.seo?.indexable === false) return new Response('Not found', { status: 404 });
  const about = buildSite(resolved, config).about.body ? ['/about'] : [];
  const xml = sitemapXml(originOf(visitor.host, visitor.port), await getSitemapData(visitor.host), about);
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
}
