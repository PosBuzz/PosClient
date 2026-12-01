/**
 * The preview link (PLAN 11): `?preview=<token>` once puts the token in a cookie for this host and leaves a clean address;
 * `?preview=off` forgets it. The backend alone decides whether a token is good.
 */
export const PREVIEW_COOKIE = 'sf_preview';
/** Set by our proxy only, from the cookie; whatever a browser sends under this name is removed */
export const PREVIEW_HEADER = 'x-store-preview';
export const PREVIEW_SECONDS = 2 * 60 * 60;

export const isPreviewToken = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
