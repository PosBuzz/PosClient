/** Rules of PLAN section 21.2 in one place, so the service, the tests and the docs agree */
export const CODE_LENGTH = 6;
export const CODE_TTL_MINUTES = 10;
export const CODE_TTL_MS = CODE_TTL_MINUTES * 60_000;
/** Wrong tries after which the challenge is dead and the person must sign in again */
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_CODES_PER_HOUR = 5;
export const CHALLENGE_MAX_LIFE_MS = 60 * 60_000;

export const INVALID_CODE_MESSAGE = 'The code is wrong or has expired.';
export const CODE_NOT_SENT_MESSAGE =
  'We could not email you a code. Please contact your administrator.';
