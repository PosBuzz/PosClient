import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A stand-in for Amazon SNS: a key and a certificate made fresh for the test run (never committed), and signing written out
 * from Amazon's rules on its own, so it does not borrow the code under test.
 */
export function snsSigner(days = 1) {
  const folder = mkdtempSync(join(tmpdir(), 'sns-'));
  const keyFile = join(folder, 'key.pem');
  const certFile = join(folder, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyFile,
      '-out',
      certFile,
      '-days',
      String(days),
      '-subj',
      '/CN=sns.amazonaws.com',
    ],
    { stdio: 'ignore' },
  );
  const key = readFileSync(keyFile, 'utf8');
  const certificate = readFileSync(certFile, 'utf8');
  rmSync(folder, { recursive: true, force: true });

  const sign = (envelope: Record<string, unknown>) => {
    const names =
      envelope.Type === 'Notification'
        ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
        : [
            'Message',
            'MessageId',
            'SubscribeURL',
            'Timestamp',
            'Token',
            'TopicArn',
            'Type',
          ];
    let text = '';
    for (const name of names) {
      const value = envelope[name];
      if (value === undefined) continue;
      text += `${name}\n${typeof value === 'string' ? value : JSON.stringify(value)}\n`;
    }
    return createSign(
      envelope.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1',
    )
      .update(text, 'utf8')
      .sign(key, 'base64');
  };

  const certUrl =
    'https://sns.ap-southeast-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
  /** A signed envelope; `over` replaces fields before signing */
  const envelope = (over: Record<string, unknown> = {}) => {
    const body: Record<string, unknown> = {
      Type: 'Notification',
      MessageId: '20d48143-6af4-571d-b7cb-d211e6a2ac69',
      TopicArn: 'arn:aws:sns:ap-southeast-1:354285753755:bpt_01823072645',
      Message: '{}',
      Timestamp: '2026-12-02T10:00:00.000Z',
      SignatureVersion: '1',
      SigningCertURL: certUrl,
      ...over,
    };
    return { ...body, Signature: sign(body) };
  };
  return { certificate, certUrl, sign, envelope };
}
