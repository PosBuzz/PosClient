import { Resend } from 'resend';
import {
  WEBHOOK_TOLERANCE_SECONDS,
  signSvix,
  verifySvixSignature,
} from './svix-signature';

const secret = `whsec_${Buffer.from('a-test-signing-secret-32-bytes!!').toString('base64')}`;
const body = JSON.stringify({
  type: 'email.bounced',
  data: { email_id: 'e1' },
});
const now = 1_800_000_000;

describe('verifySvixSignature', () => {
  it('[BE-EMAIL-001] accepts a request signed with the secret', () => {
    const signature = signSvix(secret, 'msg_1', now, body);
    expect(
      verifySvixSignature(
        secret,
        body,
        { id: 'msg_1', timestamp: String(now), signature },
        now,
      ),
    ).toBe(true);
  });

  it('[BE-EMAIL-002] rejects a changed body, a wrong secret, a changed id and a missing header', () => {
    const signature = signSvix(secret, 'msg_1', now, body);
    const headers = { id: 'msg_1', timestamp: String(now), signature };
    expect(verifySvixSignature(secret, body + ' ', headers, now)).toBe(false);
    const other = `whsec_${Buffer.from('another-secret-another-secret!!!').toString('base64')}`;
    expect(verifySvixSignature(other, body, headers, now)).toBe(false);
    expect(
      verifySvixSignature(secret, body, { ...headers, id: 'msg_2' }, now),
    ).toBe(false);
    expect(
      verifySvixSignature(
        secret,
        body,
        { ...headers, signature: undefined },
        now,
      ),
    ).toBe(false);
    expect(verifySvixSignature('', body, headers, now)).toBe(false);
  });

  it('[BE-EMAIL-003] rejects a replay outside the 5-minute window, in both directions', () => {
    const signature = signSvix(secret, 'msg_1', now, body);
    const headers = { id: 'msg_1', timestamp: String(now), signature };
    expect(
      verifySvixSignature(
        secret,
        body,
        headers,
        now + WEBHOOK_TOLERANCE_SECONDS,
      ),
    ).toBe(true);
    expect(
      verifySvixSignature(
        secret,
        body,
        headers,
        now + WEBHOOK_TOLERANCE_SECONDS + 1,
      ),
    ).toBe(false);
    expect(
      verifySvixSignature(
        secret,
        body,
        headers,
        now - WEBHOOK_TOLERANCE_SECONDS - 1,
      ),
    ).toBe(false);
    expect(
      verifySvixSignature(secret, body, { ...headers, timestamp: 'abc' }, now),
    ).toBe(false);
  });

  it('[BE-EMAIL-004] accepts any one of several signatures (secret rotation) and ignores unknown versions', () => {
    const good = signSvix(secret, 'msg_1', now, body);
    const headers = { id: 'msg_1', timestamp: String(now) };
    expect(
      verifySvixSignature(
        secret,
        body,
        { ...headers, signature: `v1,AAAA ${good}` },
        now,
      ),
    ).toBe(true);
    expect(
      verifySvixSignature(
        secret,
        body,
        { ...headers, signature: good.replace('v1,', 'v2,') },
        now,
      ),
    ).toBe(false);
    expect(
      verifySvixSignature(secret, body, { ...headers, signature: 'v1,' }, now),
    ).toBe(false);
  });

  it('[BE-EMAIL-005] agrees with the official resend package on a signed request (guards against drift)', () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signSvix(secret, 'msg_9', timestamp, body);
    const resend = new Resend('re_test_key');
    expect(() =>
      resend.webhooks.verify({
        payload: body,
        headers: { id: 'msg_9', timestamp: String(timestamp), signature },
        webhookSecret: secret,
      }),
    ).not.toThrow();
    expect(() =>
      resend.webhooks.verify({
        payload: body + 'x',
        headers: { id: 'msg_9', timestamp: String(timestamp), signature },
        webhookSecret: secret,
      }),
    ).toThrow();
    expect(
      verifySvixSignature(secret, body, {
        id: 'msg_9',
        timestamp: String(timestamp),
        signature,
      }),
    ).toBe(true);
  });
});
