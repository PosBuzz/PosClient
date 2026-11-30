import { randomInt } from 'crypto';

/** No 0/O/1/I: a code read out over the phone or typed from an SMS is not mixed up */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

/** A typed code in its stored form: upper case, no spaces around it */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}

/** A random single-use code such as `EID-K7M2QX`. The prefix is the shop's own word (letters and digits only). */
export function generateCode(prefix = '', length = 8): string {
  const clean = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
  let body = '';
  for (let i = 0; i < length; i += 1) {
    body += ALPHABET[randomInt(ALPHABET.length)];
  }
  return clean ? `${clean}-${body}` : body;
}

export type CodeProblem =
  | 'not_found'
  | 'inactive'
  | 'expired'
  | 'used_up'
  | 'wrong_customer'
  | 'promotion_inactive';

export interface CodeFacts {
  active: boolean;
  expires_at: Date | null;
  max_redemptions: number | null;
  redeemed_count: number;
  /** Bound to one customer (UNIQUE codes made for a recipient) */
  customer_id: number | null;
  phone: string | null;
  promotion_active: boolean;
  promotion_starts_at: Date;
  promotion_ends_at: Date | null;
}

/** Why a code cannot be used right now, or null when it can. `customerId`/`phone` is who is buying (null: walk-in). */
export function codeProblem(
  code: CodeFacts,
  now: Date,
  buyer: { customerId?: number | null; phone?: string | null },
): CodeProblem | null {
  if (!code.active) return 'inactive';
  if (code.expires_at && code.expires_at.getTime() <= now.getTime()) {
    return 'expired';
  }
  if (
    code.max_redemptions !== null &&
    code.redeemed_count >= code.max_redemptions
  ) {
    return 'used_up';
  }
  if (!code.promotion_active) return 'promotion_inactive';
  if (
    code.promotion_starts_at.getTime() > now.getTime() ||
    (code.promotion_ends_at && code.promotion_ends_at.getTime() < now.getTime())
  ) {
    return 'promotion_inactive';
  }
  if (code.customer_id !== null || code.phone !== null) {
    const sameCustomer =
      code.customer_id !== null && buyer.customerId === code.customer_id;
    const samePhone = code.phone !== null && buyer.phone === code.phone;
    if (!sameCustomer && !samePhone) return 'wrong_customer';
  }
  return null;
}

export const CODE_PROBLEM_MESSAGE: Record<CodeProblem, string> = {
  not_found: 'That code is not valid.',
  inactive: 'That code has been switched off.',
  expired: 'That code has expired.',
  used_up: 'That code has already been used.',
  wrong_customer: 'That code belongs to another customer.',
  promotion_inactive: 'The offer for that code is not running now.',
};
