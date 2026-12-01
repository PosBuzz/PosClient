import { snsSigner } from '../../../test/helpers/sns';
import {
  BkashSnsService,
  parseSns,
  SnsHttp,
  snsUrl,
  stringToSign,
  transactionOf,
} from './bkash-sns.service';

const CERT =
  'https://sns.ap-southeast-1.amazonaws.com/SimpleNotificationService-abc123.pem';

describe('bKash instant payment notification (Amazon SNS)', () => {
  const signer = snsSigner();

  afterEach(() => jest.restoreAllMocks());

  it('[BE-SPAY-420] only https addresses on a regional SNS host are ever fetched', () => {
    expect(snsUrl(CERT, 'certificate')?.hostname).toBe(
      'sns.ap-southeast-1.amazonaws.com',
    );
    for (const host of ['us-east-1', 'eu-central-1', 'us-gov-west-1']) {
      expect(
        snsUrl(
          `https://sns.${host}.amazonaws.com/SimpleNotificationService-a.pem`,
          'certificate',
        ),
      ).not.toBeNull();
    }
    for (const bad of [
      CERT.replace('https', 'http'),
      CERT.replace('.com/', '.com:8443/'),
      CERT.replace('https://', 'https://user:pass@'),
      CERT.replace('.amazonaws.com', '.amazonaws.com.evil.example'),
      CERT.replace('sns.ap-southeast-1', 'sns.s3'),
      CERT.replace('sns.ap-southeast-1', 'sns.s3-us-west-2'),
      CERT.replace('sns.ap-southeast-1', 'bucket.s3'),
      CERT.replace('sns.ap-southeast-1.amazonaws.com', '169.254.169.254'),
      CERT.replace('.pem', '.pem?x=1'),
      CERT.replace('SimpleNotificationService-abc123.pem', 'other.pem'),
      'file:///etc/passwd',
      'not a url',
      42,
    ]) {
      expect([bad, snsUrl(bad, 'certificate')]).toEqual([bad, null]);
    }
    const subscribe =
      'https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription&Token=t';
    expect(snsUrl(subscribe, 'subscribe')).not.toBeNull();
    expect(
      snsUrl(subscribe.replace('ConfirmSubscription', 'Publish'), 'subscribe'),
    ).toBeNull();
    expect(
      snsUrl(subscribe.replace('.com/?', '.com/x?'), 'subscribe'),
    ).toBeNull();
  });

  it('[BE-SPAY-421] SnsHttp follows no redirect, so a checked address cannot send us elsewhere', async () => {
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response('', {
        status: 302,
        headers: { location: 'http://169.254.169.254/' },
      }),
    );
    const answer = await new SnsHttp().get(new URL(CERT));
    expect(answer.status).toBe(302);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0][0]).toBe(CERT);
    expect(fetched.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });

  it('[BE-SPAY-422] {BkashSnsService.verify} (failure) a redirect, a bad certificate, another key or an expired certificate is not a signature', async () => {
    const envelope = parseSns(signer.envelope({ Message: '{"trxID":"A"}' }))!;
    const service = (status: number, text: string) =>
      new BkashSnsService({
        get: () => Promise.resolve({ status, text }),
      });
    expect(await service(200, signer.certificate).verify(envelope)).toBe(true);
    expect(await service(302, '').verify(envelope)).toBe(false);
    expect(await service(200, 'not a certificate').verify(envelope)).toBe(
      false,
    );
    expect(await service(200, snsSigner().certificate).verify(envelope)).toBe(
      false,
    );
    jest.useFakeTimers({ now: Date.now() + 3 * 86_400_000 });
    expect(await service(200, signer.certificate).verify(envelope)).toBe(false);
    jest.useRealTimers();
    const down = new BkashSnsService({
      get: () => Promise.reject(new Error('down')),
    });
    expect(await down.verify(envelope)).toBe(false);
    expect(await down.confirm(envelope)).toBe(false);
  });

  it('[BE-SPAY-423] reads the envelope and the payment in it, from text or an object, and signs the fields Amazon signs', () => {
    expect(parseSns('not json')).toBeNull();
    expect(parseSns('[]')).toBeNull();
    expect(parseSns({ Type: 'Notification' })).toBeNull();
    expect(
      parseSns({ ...signer.envelope(), SignatureVersion: '9' }),
    ).toBeNull();
    const envelope = parseSns(
      JSON.stringify(
        signer.envelope({
          Subject: 'Paid',
          Message: JSON.stringify({
            merchantInvoiceNumber: 'pa_1',
            debitMSISDN: '8801700000001',
            amount: 100,
          }),
        }),
      ),
    )!;
    expect(stringToSign(envelope).split('\n').slice(0, 1)).toEqual(['Message']);
    expect(stringToSign(envelope)).toContain('\nSubject\nPaid\n');
    expect(transactionOf(envelope)).toEqual({
      merchantInvoiceNumber: 'pa_1',
      amount: '100',
    });
    expect(transactionOf({ ...envelope, Message: 'hello' })).toBeNull();
  });
});
