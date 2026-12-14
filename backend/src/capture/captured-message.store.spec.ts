import { Prisma } from '@prisma/client';
import {
  CAPTURE_PRUNE_EVERY_MS,
  CAPTURE_RETENTION_DAYS,
  CapturedMessageStore,
} from './captured-message.store';

const DAY = 24 * 60 * 60_000;

function fakePrisma() {
  const create = jest.fn().mockResolvedValue({});
  const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
  return {
    create,
    deleteMany,
    prisma: { capturedMessage: { create, deleteMany } } as never,
  };
}

describe('CapturedMessageStore (D-140)', () => {
  it('[BE-CAP-010] (happy-path) writes every field of an email and defaults the missing ones to null', async () => {
    const { create, prisma } = fakePrisma();
    const store = new CapturedMessageStore(prisma);
    await store.record({
      channel: 'EMAIL',
      recipient: 'a@example.test',
      subject: 'Hello',
      bodyText: 'text',
      bodyHtml: '<p>text</p>',
      fromAddress: 'PosBuzz <store@posbuzz.com>',
      replyTo: 'shop@example.test',
      kind: 'login-code',
      stream: 'transactional',
      consumerId: 7,
      providerMessageId: 'cap_1',
      headers: { 'List-Unsubscribe': '<https://x>' },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        channel: 'EMAIL',
        recipient: 'a@example.test',
        subject: 'Hello',
        body_text: 'text',
        body_html: '<p>text</p>',
        from_address: 'PosBuzz <store@posbuzz.com>',
        reply_to: 'shop@example.test',
        kind: 'login-code',
        stream: 'transactional',
        consumer_id: 7,
        provider_message_id: 'cap_1',
        sms_segments: null,
        sms_encoding: null,
        headers: { 'List-Unsubscribe': '<https://x>' },
      },
    });
    await store.record({
      channel: 'SMS',
      recipient: '8801712345678',
      bodyText: 'hi',
    });
    const sms = create.mock.calls[1][0].data;
    expect(sms).toMatchObject({
      channel: 'SMS',
      subject: null,
      body_html: null,
      from_address: null,
      reply_to: null,
      kind: null,
      stream: null,
      consumer_id: null,
      provider_message_id: null,
      sms_segments: null,
      sms_encoding: null,
    });
    expect(sms.headers).toBe(Prisma.JsonNull);
  });

  it('[BE-CAP-011] (happy-path) deletes rows older than 30 days, and sweeps at most once an hour', async () => {
    const { deleteMany, prisma } = fakePrisma();
    const store = new CapturedMessageStore(prisma);
    const now = new Date('2026-12-15T10:00:00Z');
    expect(await store.pruneIfDue(now)).toBe(3);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        created_at: {
          lt: new Date(now.getTime() - CAPTURE_RETENTION_DAYS * DAY),
        },
      },
    });
    expect(CAPTURE_RETENTION_DAYS).toBe(30);
    // within the hour: no second sweep
    expect(
      await store.pruneIfDue(
        new Date(now.getTime() + CAPTURE_PRUNE_EVERY_MS - 1),
      ),
    ).toBe(0);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    // after the hour: it sweeps again
    expect(
      await store.pruneIfDue(new Date(now.getTime() + CAPTURE_PRUNE_EVERY_MS)),
    ).toBe(3);
    expect(deleteMany).toHaveBeenCalledTimes(2);
  });

  it('[BE-CAP-012] (happy-path) a write sweeps old rows too, so no scheduled job is needed', async () => {
    const { deleteMany, prisma } = fakePrisma();
    const store = new CapturedMessageStore(prisma);
    await store.record({
      channel: 'SMS',
      recipient: '8801712345678',
      bodyText: 'hi',
    });
    expect(deleteMany).toHaveBeenCalledTimes(1);
    await store.record({
      channel: 'SMS',
      recipient: '8801712345678',
      bodyText: 'hi',
    });
    expect(deleteMany).toHaveBeenCalledTimes(1);
  });
});
