import { randomInt } from 'crypto';

const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 24 base62 characters is about 143 bits: far past guessing, and the plan asks for 22 or more (PLAN 24) */
export const INVOICE_TOKEN_LENGTH = 24;

/** Invoice links stay valid for two years (PLAN 27.4 Q11) */
export const INVOICE_VALID_DAYS = 730;

/** A random base62 token from the system's secure random source (`randomInt` is unbiased). Never derived from the sale id. */
export function generateInvoiceToken(length = INVOICE_TOKEN_LENGTH): string {
  let token = '';
  for (let i = 0; i < length; i += 1) {
    token += ALPHABET[randomInt(ALPHABET.length)];
  }
  return token;
}

/** Cheap shape check done before any database lookup, so a scanner's junk costs nothing */
export function isPlausibleInvoiceToken(value: string): boolean {
  return /^[0-9A-Za-z]{22,64}$/.test(value);
}

export function invoiceExpiry(from: Date): Date {
  return new Date(from.getTime() + INVOICE_VALID_DAYS * 24 * 3600 * 1000);
}
