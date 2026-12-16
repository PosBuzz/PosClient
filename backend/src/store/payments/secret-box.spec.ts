import { maskSecret, redact, REDACTED } from './redact';
import { openSecret, sealSecret, SecretBoxError } from './secret-box';

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');
const AAD = 'cred:1:SSLCOMMERZ';

describe('gateway credential encryption (AES-256-GCM)', () => {
  it('[BE-SPAY-001] a sealed value opens with the same key and the same shop, and is not readable as stored', () => {
    const sealed = sealSecret('{"store_passwd":"s3cret-value"}', KEY, AAD);
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain('s3cret');
    expect(openSecret(sealed, KEY, AAD)).toBe(
      '{"store_passwd":"s3cret-value"}',
    );
  });

  it('[BE-SPAY-002] sealing the same text twice gives different values (a fresh nonce each time)', () => {
    expect(sealSecret('same', KEY, AAD)).not.toBe(sealSecret('same', KEY, AAD));
  });

  it('[BE-SPAY-003] another key, another shop or another gateway cannot open a sealed value', () => {
    const sealed = sealSecret('top secret', KEY, AAD);
    expect(() => openSecret(sealed, OTHER_KEY, AAD)).toThrow(SecretBoxError);
    expect(() => openSecret(sealed, KEY, 'cred:2:SSLCOMMERZ')).toThrow(
      SecretBoxError,
    );
    expect(() => openSecret(sealed, KEY, 'cred:1:BKASH')).toThrow(
      SecretBoxError,
    );
  });

  it('[BE-SPAY-004] a changed or malformed value is refused with a message that never shows the text or the key', () => {
    const sealed = sealSecret('top secret', KEY, AAD);
    const parts = sealed.split('.');
    const tampered = [
      parts[0],
      parts[1],
      parts[2],
      Buffer.from('x').toString('base64url'),
    ].join('.');
    for (const bad of [
      tampered,
      'v2.a.b.c',
      'plain text',
      `${sealed}.extra`,
      '',
    ]) {
      let message = '';
      try {
        openSecret(bad, KEY, AAD);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('The saved credentials cannot be read.');
    }
  });

  it('[BE-SPAY-005] a key that is not 32 bytes is refused, as base64 or as 64 hex characters it is accepted', () => {
    expect(() => sealSecret('x', 'short', AAD)).toThrow(
      'The payment encryption key must be 32 bytes.',
    );
    const hex = Buffer.alloc(32, 3).toString('hex');
    expect(openSecret(sealSecret('x', hex, AAD), hex, AAD)).toBe('x');
  });
});

describe('secrets in answers and screens', () => {
  it('[BE-SPAY-006] redact removes anything named like a credential, at any depth, and keeps the rest', () => {
    const cleaned = redact({
      status: 'VALID',
      tran_id: 'pa_abc',
      store_passwd: 'x',
      nested: {
        id_token: 'tok',
        refresh_token: 'r',
        app_secret: 's',
        paymentID: 'TR1',
        Authorization: 'Bearer z',
      },
      list: [{ password: 'p', amount: '10.00' }],
      verify_sign: 'sig',
    }) as Record<string, unknown>;
    expect(cleaned).toEqual({
      status: 'VALID',
      tran_id: 'pa_abc',
      store_passwd: REDACTED,
      nested: {
        id_token: REDACTED,
        refresh_token: REDACTED,
        app_secret: REDACTED,
        paymentID: 'TR1',
        Authorization: REDACTED,
      },
      list: [{ password: REDACTED, amount: '10.00' }],
      verify_sign: REDACTED,
    });
  });

  it('[BE-SPAY-007] redact stops at a deep or huge value instead of storing it', () => {
    expect(JSON.stringify(redact({ a: 'x'.repeat(900) }))).toContain(
      'x'.repeat(500),
    );
    expect(JSON.stringify(redact({ a: 'x'.repeat(900) }))).not.toContain(
      'x'.repeat(501),
    );
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };
    expect(JSON.stringify(redact(deep))).toContain(REDACTED);
  });

  it('[BE-SPAY-008] maskSecret shows only the last four characters of a long secret and nothing of a short one', () => {
    expect(maskSecret('abcdefgh1234')).toBe('••••1234');
    expect(maskSecret('short')).toBe('••••');
  });
});
