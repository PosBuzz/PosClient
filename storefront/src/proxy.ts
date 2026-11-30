import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy } from './lib/csp';
import { env } from './lib/env';
import { gate, gatePage } from './lib/gate';
import { parseHost } from './lib/host';

export async function proxy(request: NextRequest) {
  const visitor = parseHost(request.headers.get('host'));
  const decision = visitor
    ? await gate(visitor, `${request.nextUrl.pathname}${request.nextUrl.search}`)
    : ({ kind: 'page', page: 'unknown' } as const);

  if (decision.kind === 'redirect') return NextResponse.redirect(decision.location, 301);
  if (decision.kind === 'page') {
    const page = gatePage(decision.page);
    return new NextResponse(page.body, { status: page.status, headers: page.headers });
  }

  const { noindex, production } = env();
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = contentSecurityPolicy(nonce, !production);
  // Next reads the nonce from the request's own CSP header and puts it on its scripts
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  if (noindex) response.headers.set('x-robots-tag', 'noindex, nofollow');
  return response;
}

export const config = {
  // The browser's calls (/api/…) answer for themselves; build assets need no shop
  matcher: ['/((?!api/|_next/static|_next/image|_next/webpack-hmr).*)'],
};
