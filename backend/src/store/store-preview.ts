import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/** Preview links show the shop's draft site to someone who is not signed in (PLAN 11, "preview link for unpublished changes") */
export const PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A new unguessable token: 256 random bits, URL safe. It is shown once; only its hash is stored. */
export const newPreviewToken = (): string =>
  randomBytes(32).toString('base64url');

export const hashPreviewToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Whether `token` is the one whose hash is stored; a wrong shape or a missing hash never matches */
export function previewTokenMatches(
  token: unknown,
  storedHash: string | null | undefined,
): boolean {
  if (typeof token !== 'string' || !PREVIEW_TOKEN_PATTERN.test(token)) {
    return false;
  }
  if (!storedHash || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return timingSafeEqual(
    Buffer.from(hashPreviewToken(token), 'hex'),
    Buffer.from(storedHash, 'hex'),
  );
}
