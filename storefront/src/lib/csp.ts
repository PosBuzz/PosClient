/**
 * The pages' Content-Security-Policy (PLAN 9.8). Scripts only with this request's nonce; pictures from https because
 * Cloudinary and a shop's logo live there. Meta's and Google's hosts are added only for a shop that switched them on, and
 * their scripts are still not loaded until the visitor accepts (they are added by our own nonced script).
 */
export function contentSecurityPolicy(nonce: string, development: boolean, tracking?: { meta: boolean; ga4: boolean }): string {
  const script = [
    ...(tracking?.meta ? ['https://connect.facebook.net'] : []),
    ...(tracking?.ga4 ? ['https://www.googletagmanager.com'] : []),
  ];
  const connect = [
    ...(tracking?.meta ? ['https://connect.facebook.net', 'https://www.facebook.com'] : []),
    ...(tracking?.ga4
      ? ['https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://*.analytics.google.com']
      : []),
  ];
  // The Pixel falls back to a form post or a frame to facebook.com when an image request is too long
  const meta = tracking?.meta ? ' https://www.facebook.com' : '';
  return [
    "default-src 'self'",
    [`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`, ...(development ? ["'unsafe-eval'"] : []), ...script].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    [`connect-src 'self'${development ? ' ws:' : ''}`, ...connect].join(' '),
    ...(meta ? [`frame-src${meta}`] : []),
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self'${meta}`,
    "frame-ancestors 'none'",
  ].join('; ');
}
