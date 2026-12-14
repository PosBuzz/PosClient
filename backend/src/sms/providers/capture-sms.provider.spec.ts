import { CaptureSmsProvider } from './capture-sms.provider';
import { SmsSendError } from '../sms.types';

const store = () => {
  const record = jest.fn().mockResolvedValue(undefined);
  return { record, provider: new CaptureSmsProvider({ record } as never) };
};

describe('CaptureSmsProvider (D-140)', () => {
  it('[BE-CAP-020] (happy-path) keeps the text, bills the same segments as the real counter and reports delivered', async () => {
    const { record, provider } = store();
    const result = await provider.sendOne({
      senderId: 'PosBuzz',
      transactionType: 'T',
      to: '8801712345678',
      message: 'Your code is 12345',
    });
    expect(provider.name).toBe('capture');
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]).toMatchObject({
      to: '8801712345678',
      smsCount: 1,
      langType: 'English',
    });
    expect(result.accepted[0].trackingId).toMatch(/^cap-trk-/);
    expect(result.trxnId).toMatch(/^cap-trx-/);
    expect(record).toHaveBeenCalledWith({
      channel: 'SMS',
      recipient: '8801712345678',
      bodyText: 'Your code is 12345',
      fromAddress: 'PosBuzz',
      kind: 'T',
      providerMessageId: result.accepted[0].trackingId,
      smsSegments: 1,
      smsEncoding: 'GSM-7',
    });
    expect(await provider.deliveryReport()).toEqual({
      state: 'DELIVERED',
      detail: 'Captured',
    });
  });

  it('[BE-CAP-021] (happy-path) a Bangla text is Unicode and takes the segments a real send would', async () => {
    const { record, provider } = store();
    const text = 'ঈদ অফার: '.repeat(10);
    const result = await provider.sendOne({
      senderId: 'PosBuzz',
      transactionType: 'P',
      to: '8801712345678',
      message: text,
    });
    expect(result.accepted[0].langType).toBe('Unicode');
    expect(result.accepted[0].smsCount).toBeGreaterThan(1);
    expect(record.mock.calls[0][0]).toMatchObject({
      smsEncoding: 'UCS-2',
      smsSegments: result.accepted[0].smsCount,
      kind: 'P',
    });
  });

  it('[BE-CAP-022] (happy-path) each recipient is kept with its own text and tracking id; a number MiMSMS would refuse is refused and not kept', async () => {
    const { record, provider } = store();
    const many = await provider.sendOneToMany({
      senderId: 'PosBuzz',
      transactionType: 'P',
      to: ['8801712345678', '01712345678', '8801812345678'],
      message: 'Sale today',
    });
    expect(many.accepted.map((a) => a.to)).toEqual([
      '8801712345678',
      '8801812345678',
    ]);
    expect(many.rejected).toEqual([
      { to: '01712345678', error: 'Invalid mobile number' },
    ]);
    expect(new Set(many.accepted.map((a) => a.trackingId)).size).toBe(2);
    const personal = await provider.sendPersonalised({
      senderId: 'PosBuzz',
      transactionType: 'P',
      items: [
        { to: '8801712345678', message: 'Hi Rina' },
        { to: '8801812345678', message: 'Hi Karim' },
      ],
    });
    expect(personal.accepted).toHaveLength(2);
    expect(record.mock.calls.map((c) => c[0].bodyText)).toEqual([
      'Sale today',
      'Sale today',
      'Hi Rina',
      'Hi Karim',
    ]);
    // a second call never repeats an id
    const ids = [...many.accepted, ...personal.accepted].map(
      (a) => a.trackingId,
    );
    expect(new Set(ids).size).toBe(4);
  });

  it('[BE-CAP-023] (failure) an empty or oversized call is rejected, and the balance never runs low', async () => {
    const { record, provider } = store();
    const call = (to: string[]) =>
      provider.sendOneToMany({
        senderId: 'PosBuzz',
        transactionType: 'P',
        to,
        message: 'x',
      });
    await expect(call([])).rejects.toMatchObject({
      name: 'SmsSendError',
      kind: 'rejected',
    });
    await expect(
      call(Array.from({ length: 1001 }, () => '8801712345678')),
    ).rejects.toBeInstanceOf(SmsSendError);
    expect(record).not.toHaveBeenCalled();
    expect(await provider.balance()).toEqual({
      balancePoisha: 100_000_00,
      expiresAt: null,
    });
  });
});
