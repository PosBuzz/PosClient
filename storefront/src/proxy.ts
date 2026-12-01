import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy } from './lib/csp';
import { env } from './lib/env';
import { gate, gatePage } from './lib/gate';
import { originOf, parseHost, type VisitorHost } from './lib/host';
import { isPreviewToken, PREVIEW_COOKIE, PREVIEW_HEADER, PREVIEW_SECONDS } from './lib/preview';

export async function proxy(request: NextRequest) {
  const visitor = parseHost(request.headers.get('host'));
  const asked = request.nextUrl.searchParams.get('preview');
  const cookie = request.cookies.get(PREVIEW_COOKIE)?.value;
  // A token in the address wins over the cookie, so a new link replaces an old one
  const token = asked !== null ? asked : cookie;
  const preview = isPreviewToken(token) ? token : undefined;
  const decision = visitor
    ? await gate(visitor, `${request.nextUrl.pathname}${request.nextUrl.search}`, preview)
    : ({ kind: 'page', page: 'unknown' } as const);

  if (decision.kind === 'redirect') {
    // A preview answer is this visitor's only; browsers keep a 301 for good, so it gets a temporary redirect
    return NextResponse.redirect(decision.location, preview ? 302 : 301);
  }
  if (visitor && asked !== null && (decision.kind !== 'page' || !['unknown', 'unavailable'].includes(decision.page))) {
    return keepPreview(request, visitor, preview);
  }
  if (decision.kind === 'page') {
    const page = gatePage(decision.page);
    return new NextResponse(page.body, { status: page.status, headers: page.headers });
  }

  const { noindex, production } = env();
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = contentSecurityPolicy(nonce, !production, decision.tracking);
  // Next reads the nonce from the request's own CSP header and puts it on its scripts
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  headers.delete(PREVIEW_HEADER);
  const previewing = decision.preview === true;
  if (previewing && preview) headers.set(PREVIEW_HEADER, preview);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  if (noindex || decision.noindex) response.headers.set('x-robots-tag', 'noindex, nofollow');
  if (previewing) response.headers.set('cache-control', 'private, no-store');
  // A token that no longer works (revoked or replaced) is forgotten
  else if (cookie) response.cookies.delete(PREVIEW_COOKIE);
  return response;
}

/** Puts the token in this host's cookie, or forgets it, and goes on to the same address without it */
function keepPreview(request: NextRequest, visitor: VisitorHost, preview: string | undefined) {
  const query = new URLSearchParams(request.nextUrl.search);
  query.delete('preview');
  const search = query.toString();
  const origin = originOf(visitor.host, visitor.port);
  const response = NextResponse.redirect(`${origin}${request.nextUrl.pathname}${search ? `?${search}` : ''}`, 302);
  if (preview) {
    response.cookies.set(PREVIEW_COOKIE, preview, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https:'),
      path: '/',
      maxAge: PREVIEW_SECONDS,
    });
  } else {
    response.cookies.delete(PREVIEW_COOKIE);
  }
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('cache-control', 'no-store');
  return response;
}

export const config = {
  // The browser's calls (/api/…) answer for themselves; build assets need no shop
  matcher: ['/((?!api/|_next/static|_next/image|_next/webpack-hmr).*)'],
};
