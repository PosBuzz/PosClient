import { returnParams } from '@/lib/requests';

export const dynamic = 'force-dynamic';

/**
 * Where a gateway sends the customer's browser (SSLCommerz posts a form, bKash uses a link). Nothing here is believed: the
 * few fields it carries go on to the result page, which asks the server, which asks the gateway.
 */
async function back(request: Request, context: { params: Promise<{ gateway: string; attempt: string }> }) {
  const { gateway, attempt } = await context.params;
  const source: Record<string, unknown> = Object.fromEntries(new URL(request.url).searchParams);
  if (request.method === 'POST') {
    const form = await request.formData().catch(() => null);
    if (form) for (const [key, value] of form.entries()) if (typeof value === 'string') source[key] = value;
  }
  const query = new URLSearchParams(returnParams(source));
  const host = request.headers.get('host') ?? '';
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const scheme = forwarded === 'https' || forwarded === 'http' ? forwarded : new URL(request.url).protocol.replace(':', '');
  const target = `${scheme}://${host}/pay/result/${encodeURIComponent(gateway)}/${encodeURIComponent(attempt)}${query.size ? `?${query}` : ''}`;
  return new Response(null, { status: 303, headers: { location: target, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

export const GET = back;
export const POST = back;
