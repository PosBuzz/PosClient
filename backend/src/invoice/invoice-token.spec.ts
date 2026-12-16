import {
  generateInvoiceToken,
  INVOICE_TOKEN_LENGTH,
  INVOICE_VALID_DAYS,
  invoiceExpiry,
  isPlausibleInvoiceToken,
} from './invoice-token';

describe('invoice token', () => {
  it('[BE-INV-001] makes base62 tokens of at least 22 characters that do not repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      const token = generateInvoiceToken();
      expect(token).toMatch(/^[0-9A-Za-z]+$/);
      expect(token).toHaveLength(INVOICE_TOKEN_LENGTH);
      seen.add(token);
    }
    expect(INVOICE_TOKEN_LENGTH).toBeGreaterThanOrEqual(22);
    expect(seen.size).toBe(500);
  });

  it('[BE-INV-002] uses every character class of the alphabet (no biased or truncated alphabet)', () => {
    const joined = Array.from({ length: 400 }, () =>
      generateInvoiceToken(),
    ).join('');
    expect(joined).toMatch(/[0-9]/);
    expect(joined).toMatch(/[A-Z]/);
    expect(joined).toMatch(/[a-z]/);
    expect(new Set(joined).size).toBe(62);
  });

  it('[BE-INV-003] accepts only plausible tokens before any database lookup', () => {
    expect(isPlausibleInvoiceToken(generateInvoiceToken())).toBe(true);
    expect(isPlausibleInvoiceToken('42')).toBe(false);
    expect(isPlausibleInvoiceToken('a'.repeat(21))).toBe(false);
    expect(isPlausibleInvoiceToken('a'.repeat(65))).toBe(false);
    expect(isPlausibleInvoiceToken(`${'a'.repeat(21)}-`)).toBe(false);
    expect(isPlausibleInvoiceToken(`${'a'.repeat(21)}%`)).toBe(false);
  });

  it('[BE-INV-004] a link is valid for two years', () => {
    const from = new Date('2026-01-01T00:00:00Z');
    expect(INVOICE_VALID_DAYS).toBe(730);
    expect(invoiceExpiry(from).toISOString()).toBe('2028-01-01T00:00:00.000Z');
  });
});
