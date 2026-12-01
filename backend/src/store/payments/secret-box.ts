import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for the shops' gateway credentials (PLAN 9 item 5 and 13.5). The key comes from the server env and is
 * different per environment. A sealed value reads `v1.<iv>.<tag>.<ciphertext>` (base64url). The "associated data" (shop,
 * gateway, mode) is authenticated with the value, so a sealed value copied to another shop's row, or another gateway's,
 * no longer opens. Nothing here logs, and errors never include the plaintext or the key.
 */
const VERSION = 'v1';

export class SecretBoxError extends Error {}

function keyBytes(key: string): Buffer {
  const raw = key.trim();
  const bytes = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (bytes.length !== 32) {
    throw new SecretBoxError('The payment encryption key must be 32 bytes.');
  }
  return bytes;
}

export function sealSecret(
  plaintext: string,
  key: string,
  aad: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return [
    VERSION,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    body.toString('base64url'),
  ].join('.');
}

export function openSecret(sealed: string, key: string, aad: string): string {
  const [version, iv, tag, body, ...rest] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || body === undefined || rest.length) {
    throw new SecretBoxError('The saved credentials cannot be read.');
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      keyBytes(key),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // A wrong key, a changed value and a value from another row all look the same
    throw new SecretBoxError('The saved credentials cannot be read.');
  }
}
