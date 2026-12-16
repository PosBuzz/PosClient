import type { Resend } from 'resend';
import { EmailSendError } from '../email.types';
import { InMemoryEmailProvider } from './in-memory-email.provider';
import { ResendEmailProvider } from './resend-email.provider';
import { SmtpEmailProvider } from './smtp-email.provider';

const message = {
  to: 'a@example.com',
  from: 'PosBuzz <no-reply@mail.example.com>',
  subject: 'Hi',
  html: '<p>Hi</p>',
  text: 'Hi',
  kind: 'login code!',
};

const resendWith = (send: jest.Mock) =>
  new ResendEmailProvider('re_test', { emails: { send } } as unknown as Resend);

describe('ResendEmailProvider', () => {
  it('[BE-EMAIL-010] sends through emails.send with the idempotency key and a safe tag, and returns the id', async () => {
    const send = jest
      .fn()
      .mockResolvedValue({ data: { id: 'rs_1' }, error: null });
    const result = await resendWith(send).send(message, {
      idempotencyKey: 'k1',
    });
    expect(result).toEqual({ providerMessageId: 'rs_1' });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: message.from,
        to: 'a@example.com',
        tags: [
          { name: 'kind', value: 'login_code_' },
          { name: 'stream', value: 'transactional' },
        ],
      }),
      { idempotencyKey: 'k1' },
    );
  });

  it('[BE-EMAIL-011] marks a 429 and a 500 as retryable, and a 422 as permanent', async () => {
    const outcome = async (statusCode: number | null) => {
      const send = jest.fn().mockResolvedValue({
        data: null,
        error: { name: 'x', message: 'nope', statusCode },
      });
      return resendWith(send)
        .send(message, {})
        .catch((error: EmailSendError) => error);
    };
    expect(await outcome(429)).toMatchObject({ retryable: true });
    expect(await outcome(500)).toMatchObject({ retryable: true });
    expect(await outcome(null)).toMatchObject({ retryable: true });
    expect(await outcome(422)).toMatchObject({ retryable: false });
    expect(await outcome(401)).toBeInstanceOf(EmailSendError);
  });

  it('[BE-EMAIL-012] turns a thrown network error into a retryable EmailSendError', async () => {
    const send = jest.fn().mockRejectedValue(new Error('socket hang up'));
    await expect(resendWith(send).send(message, {})).rejects.toMatchObject({
      retryable: true,
      message: expect.stringContaining('socket hang up'),
    });
  });
});

describe('SmtpEmailProvider', () => {
  const smtp = (sendMail: jest.Mock) =>
    new SmtpEmailProvider({ host: 'localhost', port: 1025, secure: false }, {
      sendMail,
    } as never);

  it('[BE-EMAIL-013] sends over the transport and returns the message id', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: '<m1@local>' });
    await expect(smtp(sendMail).send(message)).resolves.toEqual({
      providerMessageId: '<m1@local>',
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@example.com', text: 'Hi' }),
    );
  });

  it('[BE-EMAIL-014] treats a 5xx reply as permanent and a connection error as retryable', async () => {
    const refused = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('550 no such user'), { responseCode: 550 }),
      );
    await expect(smtp(refused).send(message)).rejects.toMatchObject({
      retryable: false,
    });
    const down = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(smtp(down).send(message)).rejects.toMatchObject({
      retryable: true,
    });
  });
});

describe('InMemoryEmailProvider', () => {
  it('[BE-EMAIL-015] keeps mail, finds the newest code, and dedupes on the idempotency key', async () => {
    const provider = new InMemoryEmailProvider();
    await provider.send(
      { ...message, text: 'code 123456 ok' },
      { idempotencyKey: 'a' },
    );
    await provider.send(
      { ...message, text: 'code 654321 ok' },
      { idempotencyKey: 'a' },
    );
    expect(provider.sent).toHaveLength(1);
    await provider.send({ ...message, text: 'code 222333 ok' }, {});
    expect(provider.lastCodeTo('A@Example.com')).toBe('222333');
    provider.failWith = new Error('down');
    await expect(provider.send(message, {})).rejects.toThrow('down');
    provider.reset();
    expect(provider.sent).toEqual([]);
  });
});
