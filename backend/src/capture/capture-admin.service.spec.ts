import { NotFoundException } from '@nestjs/common';
import {
  CaptureAdminService,
  CAPTURE_OFF_MESSAGE,
} from './capture-admin.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: BigInt(5),
  channel: 'EMAIL',
  recipient: 'a@example.test',
  subject: 'Your code',
  body_text: 'Line one\n\n  line two',
  body_html: '<p>hi</p>',
  from_address: 'PosBuzz <store@posbuzz.com>',
  reply_to: null,
  kind: 'login-code',
  stream: 'transactional',
  consumer_id: 7,
  provider_message_id: 'cap_1',
  sms_segments: null,
  sms_encoding: null,
  headers: { 'List-Unsubscribe': '<https://x>' },
  created_at: new Date('2026-12-15T10:00:00Z'),
  ...over,
});

function build(
  providers: { sms: string; email: string } = {
    sms: 'capture',
    email: 'capture',
  },
  rows = [row()],
) {
  const prisma = {
    capturedMessage: {
      count: jest.fn().mockResolvedValue(rows.length),
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest.fn().mockResolvedValue(rows[0] ?? null),
    },
    smsMessage: {
      findMany: jest.fn().mockResolvedValue([
        {
          tracking_id: 'cap-trk-1',
          consumer_id: 9,
          charged_poisha: 46,
          purpose: 'invoice',
        },
      ]),
    },
    consumer: {
      findMany: jest.fn().mockResolvedValue([
        { id: 7, company_name: 'Rina Fashion' },
        { id: 9, company_name: 'Karim Store' },
      ]),
    },
  };
  const config = { smsProvider: providers.sms, emailProvider: providers.email };
  const service = new CaptureAdminService(prisma as never, config as never);
  return { service, prisma };
}

describe('CaptureAdminService (D-140)', () => {
  it('[BE-CAP-040] {CaptureAdminService.status} (happy-path) capture is on when either provider is `capture`, off otherwise, and says which providers are set', () => {
    expect(build().service.status()).toEqual({
      enabled: true,
      sms_provider: 'capture',
      email_provider: 'capture',
      retention_days: 30,
    });
    expect(
      build({ sms: 'none', email: 'capture' }).service.status().enabled,
    ).toBe(true);
    expect(
      build({ sms: 'capture', email: 'none' }).service.status().enabled,
    ).toBe(true);
    expect(
      build({ sms: 'mimsms', email: 'resend' }).service.status(),
    ).toMatchObject({
      enabled: false,
      sms_provider: 'mimsms',
      email_provider: 'resend',
    });
  });

  it('[BE-CAP-041] {CaptureAdminService.list} (happy-path) lists newest first with the shop name, a one-line preview and, for SMS, the length, segments and what the shop was charged', async () => {
    const sms = row({
      id: BigInt(6),
      channel: 'SMS',
      recipient: '8801712345678',
      subject: null,
      body_text: 'ঈদ অফার',
      body_html: null,
      kind: 'T',
      consumer_id: null,
      provider_message_id: 'cap-trk-1',
      sms_segments: 1,
      sms_encoding: 'UCS-2',
    });
    const { service, prisma } = build(undefined, [sms, row()]);
    const out = await service.list({ page: 2, limit: 10 });
    expect(prisma.capturedMessage.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: 10,
      take: 10,
    });
    expect(out).toMatchObject({ enabled: true, total: 2, page: 2, limit: 10 });
    expect(out.items[0]).toEqual({
      id: '6',
      channel: 'SMS',
      created_at: '2026-12-15T10:00:00.000Z',
      recipient: '8801712345678',
      subject: null,
      preview: 'ঈদ অফার',
      from_address: 'PosBuzz <store@posbuzz.com>',
      kind: 'T',
      purpose: 'invoice',
      consumer_id: 9,
      consumer_name: 'Karim Store',
      sms_segments: 1,
      sms_encoding: 'UCS-2',
      length: 7,
      charged_poisha: 46,
    });
    expect(out.items[1]).toMatchObject({
      id: '5',
      consumer_id: 7,
      consumer_name: 'Rina Fashion',
      preview: 'Line one line two',
      length: null,
      charged_poisha: null,
      purpose: null,
    });
  });

  it('[BE-CAP-042] {CaptureAdminService.list} (happy-path) the channel and the search word narrow the list, and a long text is cut to 140 characters', async () => {
    const long = row({ body_text: 'x'.repeat(500) });
    const { service, prisma } = build(undefined, [long]);
    const out = await service.list({
      channel: 'EMAIL',
      q: '  12345 ',
      page: 1,
      limit: 25,
    });
    expect(prisma.capturedMessage.count).toHaveBeenCalledWith({
      where: {
        channel: 'EMAIL',
        OR: [
          { recipient: { contains: '12345', mode: 'insensitive' } },
          { subject: { contains: '12345', mode: 'insensitive' } },
          { body_text: { contains: '12345', mode: 'insensitive' } },
        ],
      },
    });
    expect(out.items[0].preview).toHaveLength(140);
    // a blank search is no search
    await service.list({ q: '   ', page: 1, limit: 25 });
    expect(prisma.capturedMessage.count).toHaveBeenLastCalledWith({
      where: {},
    });
  });

  it('[BE-CAP-043] {CaptureAdminService.list} (failure) with capture off nothing is read and the list is empty, so a real server shows no messages', async () => {
    const { service, prisma } = build({ sms: 'mimsms', email: 'resend' });
    expect(await service.list({ page: 1, limit: 25 })).toEqual({
      enabled: false,
      sms_provider: 'mimsms',
      email_provider: 'resend',
      retention_days: 30,
      items: [],
      total: 0,
      page: 1,
      limit: 25,
    });
    expect(prisma.capturedMessage.findMany).not.toHaveBeenCalled();
    expect(prisma.capturedMessage.count).not.toHaveBeenCalled();
  });

  it('[BE-CAP-044] {CaptureAdminService.detail} (happy-path) opens one message with its full text, html, headers and stream', async () => {
    const { service } = build();
    const out = await service.detail('5');
    expect(out).toMatchObject({
      id: '5',
      channel: 'EMAIL',
      body_text: 'Line one\n\n  line two',
      body_html: '<p>hi</p>',
      reply_to: null,
      stream: 'transactional',
      headers: { 'List-Unsubscribe': '<https://x>' },
      consumer_name: 'Rina Fashion',
    });
    const none = build(undefined, [row({ headers: null })]);
    expect((await none.service.detail('5')).headers).toBeNull();
  });

  it('[BE-CAP-045] {CaptureAdminService.detail} (failure) a message that is gone, or any message while capture is off, is a plain 404', async () => {
    const gone = build(undefined, []);
    await expect(gone.service.detail('99')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(gone.service.detail('99')).rejects.toThrow(
      'That message is not there any more.',
    );
    const off = build({ sms: 'none', email: 'none' });
    await expect(off.service.detail('5')).rejects.toThrow(CAPTURE_OFF_MESSAGE);
    expect(off.prisma.capturedMessage.findUnique).not.toHaveBeenCalled();
  });
});
