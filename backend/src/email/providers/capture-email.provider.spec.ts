import { CaptureEmailProvider } from './capture-email.provider';

const setup = () => {
  const record = jest.fn().mockResolvedValue(undefined);
  return { record, provider: new CaptureEmailProvider({ record } as never) };
};
const mail = {
  to: 'a@example.test',
  subject: 'Your sign-in code',
  html: '<p>Code 12345</p>',
  text: 'Code 12345',
  from: 'PosBuzz <store@posbuzz.com>',
  kind: 'login-code',
};

describe('CaptureEmailProvider (D-140)', () => {
  it('[BE-CAP-030] (happy-path) keeps the whole mail and answers like a successful send', async () => {
    const { record, provider } = setup();
    const result = await provider.send(
      {
        ...mail,
        replyTo: 'shop@example.test',
        stream: 'campaign',
        headers: { 'List-Unsubscribe': '<https://x>' },
        context: { consumerId: 7 },
      },
      { idempotencyKey: 'k1' },
    );
    expect(provider.name).toBe('capture');
    expect(result).toEqual({ providerMessageId: 'cap_k1' });
    expect(record).toHaveBeenCalledWith({
      channel: 'EMAIL',
      recipient: 'a@example.test',
      subject: 'Your sign-in code',
      bodyText: 'Code 12345',
      bodyHtml: '<p>Code 12345</p>',
      fromAddress: 'PosBuzz <store@posbuzz.com>',
      replyTo: 'shop@example.test',
      kind: 'login-code',
      stream: 'campaign',
      consumerId: 7,
      providerMessageId: 'cap_k1',
      headers: { 'List-Unsubscribe': '<https://x>' },
    });
  });

  it('[BE-CAP-031] (happy-path) without a key each mail gets its own id, the stream defaults to transactional, and a retry with the same key is kept once', async () => {
    const { record, provider } = setup();
    const first = await provider.send(mail);
    const second = await provider.send(mail);
    expect(first.providerMessageId).toMatch(/^cap_/);
    expect(second.providerMessageId).not.toBe(first.providerMessageId);
    expect(record.mock.calls[0][0]).toMatchObject({
      stream: 'transactional',
      replyTo: null,
      consumerId: null,
      headers: null,
    });
    const a = await provider.send(mail, { idempotencyKey: 'same' });
    const b = await provider.send(mail, { idempotencyKey: 'same' });
    expect(b).toEqual(a);
    expect(record).toHaveBeenCalledTimes(3);
  });

  it('[BE-CAP-032] (failure) a write that fails is not counted as kept, so the retry stores it', async () => {
    const { record, provider } = setup();
    record.mockRejectedValueOnce(new Error('db down'));
    await expect(provider.send(mail, { idempotencyKey: 'k' })).rejects.toThrow(
      'db down',
    );
    await expect(provider.send(mail, { idempotencyKey: 'k' })).resolves.toEqual(
      {
        providerMessageId: 'cap_k',
      },
    );
    expect(record).toHaveBeenCalledTimes(2);
  });
});
