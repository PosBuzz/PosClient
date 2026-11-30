import {
  normalizeHost,
  signStoreHost,
  STORE_SIGNATURE_TOLERANCE_SECONDS,
  subdomainHostname,
  verifyStoreSignature,
} from './store-host';

const SECRET = 'a-test-secret-that-is-long-enough-0123456789';
const NOW = 1_800_000_000;

describe('store host names', () => {
  it.each([
    ['rupkotha.localhost', 'rupkotha.localhost'],
    ['RupKotha.Localhost', 'rupkotha.localhost'],
    ['  rupkotha.posbuzz.store  ', 'rupkotha.posbuzz.store'],
    ['rupkotha.localhost:3003', 'rupkotha.localhost'],
    ['www.myshop.com.', 'www.myshop.com'],
    ['localhost', 'localhost'],
    ['a-b.c-d.example.com', 'a-b.c-d.example.com'],
  ])('[BE-STORE-001] %s is %s', (raw, expected) => {
    expect(normalizeHost(raw)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    '   ',
    '.',
    'a..b',
    '-bad.example.com',
    'bad-.example.com',
    'under_score.example.com',
    'spa ce.example.com',
    'exa/mple.com',
    'host:notaport',
    'host:123456',
    'http://example.com',
    '127.0.0.1',
    '192.168.1.10:8000',
    `${'a'.repeat(64)}.example.com`,
    `${'a.'.repeat(130)}com`,
    'пример.рф',
  ])('[BE-STORE-002] %p is not a hostname', (raw) => {
    expect(normalizeHost(raw)).toBeNull();
  });

  it('[BE-STORE-003] the free address is the shop subdomain on the base domain, lowercase; a bad subdomain gives none', () => {
    expect(subdomainHostname('Rupkotha', 'posbuzz.store')).toBe(
      'rupkotha.posbuzz.store',
    );
    expect(subdomainHostname('rupkotha', 'localhost')).toBe(
      'rupkotha.localhost',
    );
    expect(subdomainHostname('bad name', 'localhost')).toBeNull();
  });
});

describe('store host signature', () => {
  const host = 'rupkotha.localhost';
  const signed = (overrides: Partial<Record<string, unknown>> = {}) => ({
    host,
    timestamp: String(NOW),
    signature: signStoreHost(host, NOW, SECRET),
    ...overrides,
  });

  it('[BE-STORE-004] a fresh signature made with the shared secret is accepted and gives back the host', () => {
    expect(verifyStoreSignature(signed(), SECRET, NOW)).toEqual({
      valid: true,
      host,
    });
  });

  it('[BE-STORE-005] the signature is the same for the same input and differs by host, time and secret', () => {
    const base = signStoreHost(host, NOW, SECRET);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(signStoreHost(host, NOW, SECRET)).toBe(base);
    expect(signStoreHost('other.localhost', NOW, SECRET)).not.toBe(base);
    expect(signStoreHost(host, NOW + 1, SECRET)).not.toBe(base);
    expect(signStoreHost(host, NOW, `${SECRET}x`)).not.toBe(base);
  });

  it('[BE-STORE-006] a signature made with another secret, for another host or another time is refused', () => {
    expect(verifyStoreSignature(signed(), `${SECRET}x`, NOW).valid).toBe(false);
    expect(
      verifyStoreSignature(signed({ host: 'other.localhost' }), SECRET, NOW)
        .valid,
    ).toBe(false);
    expect(
      verifyStoreSignature(signed({ timestamp: String(NOW - 1) }), SECRET, NOW)
        .valid,
    ).toBe(false);
  });

  it('[BE-STORE-007] a signature older or newer than five minutes is refused; the edge of the window is accepted', () => {
    const at = (seconds: number) =>
      verifyStoreSignature(
        signed({
          timestamp: String(NOW + seconds),
          signature: signStoreHost(host, NOW + seconds, SECRET),
        }),
        SECRET,
        NOW,
      ).valid;
    expect(at(-STORE_SIGNATURE_TOLERANCE_SECONDS)).toBe(true);
    expect(at(STORE_SIGNATURE_TOLERANCE_SECONDS)).toBe(true);
    expect(at(-STORE_SIGNATURE_TOLERANCE_SECONDS - 1)).toBe(false);
    expect(at(STORE_SIGNATURE_TOLERANCE_SECONDS + 1)).toBe(false);
  });

  it.each([
    ['no host', { host: undefined }],
    ['an upper-case host', { host: 'Rupkotha.localhost' }],
    ['a host with a port', { host: 'rupkotha.localhost:3003' }],
    ['a host that is not a name', { host: '127.0.0.1' }],
    ['no timestamp', { timestamp: undefined }],
    ['a non-numeric timestamp', { timestamp: 'abc' }],
    ['a negative timestamp', { timestamp: '-5' }],
    ['a decimal timestamp', { timestamp: '1.5' }],
    ['no signature', { signature: undefined }],
    ['a short signature', { signature: 'abcd' }],
    ['a signature that is not hex', { signature: 'z'.repeat(64) }],
    ['an upper-case signature', { signature: 'A'.repeat(64) }],
    ['a non-string signature', { signature: 12345 }],
  ])('[BE-STORE-008] %s is refused', (_name, override) => {
    expect(verifyStoreSignature(signed(override), SECRET, NOW).valid).toBe(
      false,
    );
  });
});
