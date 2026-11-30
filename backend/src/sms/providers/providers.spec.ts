import { InMemorySmsProvider } from './in-memory-sms.provider';
import {
  FetchLike,
  MimsmsSmsProvider,
  mapDeliveryState,
} from './mimsms-sms.provider';
import { SmsSendError } from '../sms.types';

type Reply = { status: number; body: unknown } | Error;

function provider(reply: Reply) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({
      status: reply.status,
      text: () =>
        Promise.resolve(
          typeof reply.body === 'string'
            ? reply.body
            : JSON.stringify(reply.body),
        ),
    });
  };
  return {
    calls,
    provider: new MimsmsSmsProvider({
      baseUrl: 'https://api.test/api/V2/',
      userName: 'user',
      apiKey: 'key',
      timeoutMs: 50,
      fetch,
    }),
  };
}

const ok = (extra: object) => ({
  status: 200,
  body: { statusCode: '200', status: 'Success', trxnId: 'T1', ...extra },
});
const request = {
  senderId: 'PosBuzz',
  transactionType: 'T' as const,
  to: '8801712345678',
  message: 'hello',
};

describe('MimsmsSmsProvider', () => {
  it('[BE-SMS-030] sendOne posts to /SMS with credentials, sender, type, number and text, and stores trxnId, trackingId, sms_Count and lang_Type (happy-path)', async () => {
    const { provider: mim, calls } = provider(
      ok({
        success_Data: [
          {
            mobileNumber: '8801712345678',
            trackingId: 'TR1',
            sms_Count: 2,
            lang_Type: 'Unicode',
          },
        ],
      }),
    );
    const result = await mim.sendOne(request);
    expect(calls[0].url).toBe('https://api.test/api/V2/SMS');
    expect(calls[0].body).toEqual({
      userName: 'user',
      apiKey: 'key',
      senderId: 'PosBuzz',
      transactionType: 'T',
      mobileNumber: '8801712345678',
      message: 'hello',
    });
    expect(result).toEqual({
      trxnId: 'T1',
      accepted: [
        {
          to: '8801712345678',
          trackingId: 'TR1',
          smsCount: 2,
          langType: 'Unicode',
        },
      ],
      rejected: [],
    });
  });

  it('[BE-SMS-031] the nested success_Data quirk, a single object and different key cases are all read', async () => {
    const nested = provider(
      ok({
        success_Data: {
          success_Data: [
            { mobileNumber: '8801712345678', trackingId: 'N', smsCount: 3 },
          ],
        },
      }),
    );
    expect((await nested.provider.sendOne(request)).accepted[0]).toMatchObject({
      trackingId: 'N',
      smsCount: 3,
      langType: null,
    });
    const single = provider(
      ok({
        SUCCESS_DATA: { MobileNumber: '8801712345678', tracking_Id: 'S' },
      }),
    );
    expect((await single.provider.sendOne(request)).accepted[0]).toMatchObject({
      trackingId: 'S',
      smsCount: 1,
    });
  });

  it('[BE-SMS-032] sendOneToMany posts the numbers comma-separated to /OneToMany and sendPersonalised posts messageParameters to /DSMS', async () => {
    const many = provider(
      ok({
        success_Data: [
          { mobileNumber: '8801712345678', trackingId: 'A', sms_Count: 1 },
        ],
        error_Data: [{ mobileNumber: '8801812345678', error: 'Blocked' }],
      }),
    );
    const result = await many.provider.sendOneToMany({
      senderId: 'PosBuzz',
      transactionType: 'P',
      to: ['8801712345678', '8801812345678'],
      message: 'x',
    });
    expect(many.calls[0].url).toMatch(/\/OneToMany$/);
    expect(many.calls[0].body.mobileNumber).toBe('8801712345678,8801812345678');
    expect(result.rejected).toEqual([
      { to: '8801812345678', error: 'Blocked' },
    ]);
    const dsms = provider(
      ok({
        success_Data: [{ mobileNumber: '8801712345678', trackingId: 'D' }],
      }),
    );
    await dsms.provider.sendPersonalised({
      senderId: 'PosBuzz',
      transactionType: 'P',
      items: [{ to: '8801712345678', message: 'Hi Rina' }],
    });
    expect(dsms.calls[0].url).toMatch(/\/DSMS$/);
    expect(dsms.calls[0].body.messageParameters).toEqual([
      { mobNumber: '8801712345678', message: 'Hi Rina' },
    ]);
  });

  it('[BE-SMS-033] a batch must hold 1 to 1,000 recipients (failure)', async () => {
    const { provider: mim } = provider(ok({}));
    await expect(
      mim.sendOneToMany({
        senderId: 's',
        transactionType: 'P',
        to: [],
        message: 'x',
      }),
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(
      mim.sendPersonalised({
        senderId: 's',
        transactionType: 'P',
        items: Array.from({ length: 1001 }, () => ({ to: '1', message: 'x' })),
      }),
    ).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('[BE-SMS-034] an application error in a 200 answer, or HTTP 4xx, is a rejection: nothing was sent (failure)', async () => {
    const app = provider({
      status: 200,
      body: { statusCode: '400', responseResult: 'Invalid sender' },
    });
    await expect(app.provider.sendOne(request)).rejects.toMatchObject({
      kind: 'rejected',
      message: expect.stringContaining('Invalid sender') as string,
    });
    const http = provider({ status: 401, body: { responseResult: 'Bad key' } });
    await expect(http.provider.sendOne(request)).rejects.toMatchObject({
      kind: 'rejected',
    });
    const bare = provider({ status: 403, body: {} });
    await expect(bare.provider.sendOne(request)).rejects.toThrow('HTTP 403');
    const html = provider({ status: 404, body: '<html>' });
    await expect(html.provider.sendOne(request)).rejects.toMatchObject({
      kind: 'rejected',
    });
  });

  it('[BE-SMS-035] a 5xx, an unreadable 200 and an empty result are UNKNOWN, never retried blindly (failure)', async () => {
    for (const reply of [
      { status: 503, body: {} },
      { status: 200, body: '<html>' },
      { status: 200, body: '[]' },
      { status: 200, body: { statusCode: '200' } },
    ]) {
      const { provider: mim } = provider(reply);
      await expect(mim.sendOne(request)).rejects.toMatchObject({
        kind: 'unknown',
      });
    }
  });

  it('[BE-SMS-036] HTTP 429 and a refused connection are transient, a reset after sending is unknown (failure)', async () => {
    await expect(
      provider({ status: 429, body: {} }).provider.sendOne(request),
    ).rejects.toMatchObject({ kind: 'transient' });
    const refused = Object.assign(new Error('x'), { code: 'ECONNREFUSED' });
    await expect(
      provider(refused).provider.sendOne(request),
    ).rejects.toMatchObject({ kind: 'transient' });
    const wrapped = Object.assign(new Error('fetch failed'), {
      cause: { code: 'ENOTFOUND' },
    });
    await expect(
      provider(wrapped).provider.sendOne(request),
    ).rejects.toMatchObject({ kind: 'transient' });
    await expect(
      provider(new Error('socket hang up')).provider.sendOne(request),
    ).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('[BE-SMS-037] a timeout aborts the call and is UNKNOWN (failure)', async () => {
    const slow: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    const mim = new MimsmsSmsProvider({
      baseUrl: 'https://api.test',
      userName: 'u',
      apiKey: 'k',
      timeoutMs: 10,
      fetch: slow,
    });
    await expect(mim.sendOne(request)).rejects.toMatchObject({
      kind: 'unknown',
      message: expect.stringContaining('in time') as string,
    });
  });

  it('[BE-SMS-038] balance reads taka into poisha and the expiry date; a body without a number fails', async () => {
    const good = provider(
      ok({ balance: '1234.56', expiryDate: '2027-01-31T00:00:00Z' }),
    );
    expect(await good.provider.balance()).toEqual({
      balancePoisha: 123_456,
      expiresAt: new Date('2027-01-31T00:00:00Z'),
    });
    const numeric = provider(ok({ responseResult: 10 }));
    expect((await numeric.provider.balance()).balancePoisha).toBe(1000);
    expect((await numeric.provider.balance()).expiresAt).toBeNull();
    const badDate = provider(ok({ balance: 1, expiryDate: 'soon' }));
    expect((await badDate.provider.balance()).expiresAt).toBeNull();
    const none = provider(ok({ responseResult: 'n/a' }));
    await expect(none.provider.balance()).rejects.toBeInstanceOf(SmsSendError);
  });

  it('[BE-SMS-039] deliveryReport posts mobileNumber and trackingId to /DlrApi and maps the status', async () => {
    const delivered = provider(ok({ success_Data: [{ status: 'Delivered' }] }));
    expect(
      await delivered.provider.deliveryReport('8801712345678', 'TR1'),
    ).toEqual({ state: 'DELIVERED', detail: 'Delivered' });
    expect(delivered.calls[0].url).toMatch(/\/DlrApi$/);
    expect(delivered.calls[0].body).toMatchObject({
      mobileNumber: '8801712345678',
      trackingId: 'TR1',
    });
    const flat = provider(ok({ responseResult: 'Pending' }));
    expect(
      (await flat.provider.deliveryReport('8801712345678', 'T')).state,
    ).toBe('PENDING');
  });

  it('[BE-SMS-040] delivery wording maps to a state', () => {
    expect(mapDeliveryState('Delivered')).toBe('DELIVERED');
    expect(mapDeliveryState('Undelivered')).toBe('UNDELIVERED');
    expect(mapDeliveryState('FAILED')).toBe('UNDELIVERED');
    expect(mapDeliveryState('Submitted')).toBe('PENDING');
    expect(mapDeliveryState('weird')).toBe('UNKNOWN');
    expect(mapDeliveryState(null)).toBe('UNKNOWN');
  });

  it('[BE-SMS-041] rows without a number are ignored and an error row without text gets a default', async () => {
    const { provider: mim } = provider(
      ok({
        success_Data: [{ trackingId: 'x' }, 'junk'],
        error_Data: [{ foo: 1 }, { mobileNumber: '8801812345678' }],
      }),
    );
    const result = await mim.sendOne(request);
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([
      { to: '8801812345678', error: 'Refused by MiMSMS' },
    ]);
  });
});

describe('MimsmsSmsProvider defaults', () => {
  it('[BE-SMS-042] without an injected fetch it uses the global fetch, and numeric ids are read as text', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            statusCode: 200,
            trxnId: 987654,
            success_Data: [{ mobileNumber: 8801712345678, trackingId: 55 }],
          }),
        ),
    } as Response);
    const mim = new MimsmsSmsProvider({
      baseUrl: 'https://api.test',
      userName: 'u',
      apiKey: 'k',
      timeoutMs: 1000,
    });
    const result = await mim.sendOne(request);
    fetchSpy.mockRestore();
    expect(result.trxnId).toBe('987654');
    expect(result.accepted[0]).toMatchObject({
      to: '8801712345678',
      trackingId: '55',
    });
  });
});

describe('InMemorySmsProvider (the MiMSMS mock)', () => {
  const to = '8801712345678';

  it('[BE-SMS-050] it records the message and bills with the segment counter, with no network (happy-path)', async () => {
    const mock = new InMemorySmsProvider();
    const result = await mock.sendOne({
      senderId: 'X',
      transactionType: 'T',
      to,
      message: 'ক'.repeat(71),
    });
    expect(result.accepted[0]).toMatchObject({
      smsCount: 2,
      langType: 'Unicode',
    });
    expect(mock.lastTo(to)).toMatchObject({ call: 'one', senderId: 'X' });
    mock.smsCountOverride = 5;
    const second = await mock.sendOneToMany({
      senderId: 'X',
      transactionType: 'P',
      to: [to, '123'],
      message: 'hi',
    });
    expect(second.accepted[0].smsCount).toBe(5);
    expect(second.rejected).toEqual([
      { to: '123', error: 'Invalid mobile number' },
    ]);
    await mock.sendPersonalised({
      senderId: 'X',
      transactionType: 'P',
      items: [{ to, message: 'a' }],
    });
    expect(mock.sent.map((sms) => sms.call)).toEqual([
      'one',
      'many',
      'personalised',
    ]);
    expect(mock.lastTo('nobody')).toBeUndefined();
  });

  it('[BE-SMS-051] it can fail once, always, or time out after accepting; reset clears everything (failure)', async () => {
    const mock = new InMemorySmsProvider();
    const message = {
      senderId: 'X',
      transactionType: 'T' as const,
      to,
      message: 'hi',
    };
    mock.failNext = new SmsSendError('down', 'transient');
    await expect(mock.sendOne(message)).rejects.toMatchObject({
      kind: 'transient',
    });
    await expect(mock.sendOne(message)).resolves.toBeDefined();
    mock.failNext = new SmsSendError('down', 'transient');
    mock.failAlways = true;
    await expect(mock.sendOne(message)).rejects.toBeDefined();
    await expect(mock.balance()).rejects.toBeDefined();
    await expect(mock.deliveryReport(to, 't')).rejects.toBeDefined();
    mock.reset();
    mock.unknownAfterSend = true;
    await expect(mock.sendOne(message)).rejects.toMatchObject({
      kind: 'unknown',
    });
    expect(mock.sent).toHaveLength(1);
    mock.reset();
    expect(mock.sent).toHaveLength(0);
    await expect(
      mock.sendOneToMany({
        senderId: 'X',
        transactionType: 'P',
        to: [],
        message: 'x',
      }),
    ).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('[BE-SMS-052] balance and delivery answers can be set', async () => {
    const mock = new InMemorySmsProvider();
    mock.balancePoisha = 777;
    expect((await mock.balance()).balancePoisha).toBe(777);
    expect((await mock.deliveryReport(to, 'x')).state).toBe('DELIVERED');
    mock.deliveries.set('x', { state: 'UNDELIVERED', detail: 'off' });
    expect((await mock.deliveryReport(to, 'x')).state).toBe('UNDELIVERED');
  });

  it('[BE-SMS-053] the first polls of each tracking id can answer PENDING, every call is recorded, and reset restores the defaults', async () => {
    const mock = new InMemorySmsProvider();
    mock.pendingPolls = 1;
    expect((await mock.deliveryReport(to, 'a')).state).toBe('PENDING');
    expect((await mock.deliveryReport(to, 'a')).state).toBe('DELIVERED');
    expect((await mock.deliveryReport(to, 'b')).state).toBe('PENDING');
    expect(mock.deliveryCalls).toHaveLength(3);
    mock.defaultDelivery = { state: 'UNKNOWN', detail: null };
    mock.reset();
    expect(mock.deliveryCalls).toHaveLength(0);
    expect(mock.pendingPolls).toBe(0);
    expect((await mock.deliveryReport(to, 'a')).state).toBe('DELIVERED');
  });
});
