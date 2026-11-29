import type { ConfigService } from '../config/config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import { EmailService } from './email.service';
import { EmailSendError } from './email.types';
import type { EmailSuppressionService } from './email-suppression.service';
import { InMemoryEmailProvider } from './providers/in-memory-email.provider';

const message = {
  to: ' User@Example.COM ',
  subject: 'Code',
  html: '<p>123456</p>',
  text: '123456',
  kind: 'login-code',
};

function build(
  opts: { suppressed?: boolean; queue?: boolean; provider?: boolean } = {},
) {
  const provider = new InMemoryEmailProvider();
  const create = jest.fn().mockResolvedValue({});
  const enqueue = jest.fn().mockResolvedValue({ jobId: 'j', duplicate: false });
  const service = new EmailService(
    opts.provider === false ? null : provider,
    {
      emailFrom: 'PosBuzz <no-reply@x.test>',
      emailReplyTo: undefined,
    } as ConfigService,
    { emailLog: { create } } as unknown as PrismaService,
    {
      isSuppressed: jest.fn().mockResolvedValue(opts.suppressed ?? false),
    } as unknown as EmailSuppressionService,
    {
      isEnabled: () => opts.queue ?? false,
      enqueue,
    } as unknown as QueueService,
  );
  return { service, provider, create, enqueue };
}

describe('EmailService', () => {
  it('[BE-EMAIL-020] {EmailService.isConfigured} is false with no provider and true with one', () => {
    expect(build({ provider: false }).service.isConfigured()).toBe(false);
    expect(build().service.isConfigured()).toBe(true);
  });

  it('[BE-EMAIL-021] {EmailService.send} with no provider sends nothing and says so, so the API still works', async () => {
    const { service, create } = build({ provider: false });
    await expect(service.send(message)).resolves.toEqual({
      status: 'no_provider',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('[BE-EMAIL-022] {EmailService.send} sends directly with Redis off, lower-casing the recipient and using EMAIL_FROM', async () => {
    const { service, provider, create } = build();
    const result = await service.send(message, { idempotencyKey: 'login:1' });
    expect(result).toMatchObject({ status: 'sent' });
    expect(provider.sent[0]).toMatchObject({
      to: 'user@example.com',
      from: 'PosBuzz <no-reply@x.test>',
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        to_email: 'user@example.com',
        status: 'SENT',
        provider: 'memory',
      }),
    });
    // the send log never carries the subject or body, which can hold a code
    expect(JSON.stringify(create.mock.calls)).not.toContain('123456');
  });

  it('[BE-EMAIL-023] {EmailService.send} goes through the queue with Redis on, and not for a direct send', async () => {
    const queued = build({ queue: true });
    await expect(
      queued.service.send(message, { idempotencyKey: 'k' }),
    ).resolves.toEqual({ status: 'queued' });
    expect(queued.enqueue).toHaveBeenCalledWith(
      'email.transactional',
      'login-code',
      {
        message: expect.objectContaining({ to: 'user@example.com' }),
        idempotency_key: 'k',
      },
      { idempotencyKey: 'k' },
    );
    expect(queued.provider.sent).toHaveLength(0);
    const direct = build({ queue: true });
    await direct.service.send(message, { direct: true });
    expect(direct.enqueue).not.toHaveBeenCalled();
    expect(direct.provider.sent).toHaveLength(1);
  });

  it('[BE-EMAIL-024] {EmailService.send} falls back to a direct send when adding to the queue fails', async () => {
    const { service, provider, enqueue } = build({ queue: true });
    enqueue.mockRejectedValue(new Error('redis down'));
    await expect(service.send(message)).resolves.toMatchObject({
      status: 'sent',
    });
    expect(provider.sent).toHaveLength(1);
  });

  it('[BE-EMAIL-025] {EmailService.send} never sends to a suppressed address and logs the refusal', async () => {
    const { service, provider, create, enqueue } = build({
      suppressed: true,
      queue: true,
    });
    await expect(service.send(message)).resolves.toEqual({
      status: 'suppressed',
    });
    expect(provider.sent).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'SUPPRESSED' }),
    });
  });

  it('[BE-EMAIL-026] {EmailService.deliver} re-checks suppression, because a job can wait while a bounce arrives', async () => {
    const { service, provider } = build({ suppressed: true });
    await expect(
      service.deliver({ ...message, to: 'user@example.com' }, 'k'),
    ).resolves.toEqual({ status: 'suppressed' });
    expect(provider.sent).toHaveLength(0);
  });

  it('[BE-EMAIL-027] {EmailService.deliver} logs a failure and rethrows it as an EmailSendError', async () => {
    const { service, provider, create } = build();
    provider.failWith = new Error('boom');
    await expect(
      service.deliver({ ...message, to: 'user@example.com' }, 'k'),
    ).rejects.toBeInstanceOf(EmailSendError);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'FAILED', error: 'boom' }),
    });
    provider.failWith = new EmailSendError('bad address', false);
    await expect(
      service.deliver({ ...message, to: 'user@example.com' }, 'k'),
    ).rejects.toMatchObject({ retryable: false });
  });

  it('[BE-EMAIL-028] {EmailService.deliver} still reports success when only the log write fails', async () => {
    const { service, create } = build();
    create.mockRejectedValue(new Error('db down'));
    await expect(
      service.deliver({ ...message, to: 'user@example.com' }, 'k'),
    ).resolves.toMatchObject({ status: 'sent' });
  });
});
