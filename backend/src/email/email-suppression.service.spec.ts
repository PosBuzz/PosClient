import type { PrismaService } from '../prisma/prisma.service';
import { EmailSuppressionService } from './email-suppression.service';

function build() {
  const prisma = {
    emailSuppression: {
      findUnique: jest.fn(),
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
    emailLog: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  return {
    prisma,
    service: new EmailSuppressionService(prisma as unknown as PrismaService),
  };
}

describe('EmailSuppressionService', () => {
  it('[BE-EMAIL-030] {EmailSuppressionService.isSuppressed} looks the address up lower-cased', async () => {
    const { prisma, service } = build();
    prisma.emailSuppression.findUnique.mockResolvedValue({ id: 1 });
    await expect(service.isSuppressed(' A@B.com ')).resolves.toBe(true);
    expect(prisma.emailSuppression.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'a@b.com' } }),
    );
    prisma.emailSuppression.findUnique.mockResolvedValue(null);
    await expect(service.isSuppressed('c@d.com')).resolves.toBe(false);
  });

  it('[BE-EMAIL-031] {EmailSuppressionService.suppress} upserts, and counts a repeat event instead of failing', async () => {
    const { prisma, service } = build();
    await service.suppress('A@B.com', 'BOUNCED', 'Permanent', 'e1');
    expect(prisma.emailSuppression.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'a@b.com' },
        create: expect.objectContaining({
          reason: 'BOUNCED',
          provider_email_id: 'e1',
        }),
        update: expect.objectContaining({ event_count: { increment: 1 } }),
      }),
    );
  });

  it('[BE-EMAIL-032] {EmailSuppressionService.handleDeliveryEvent} suppresses a permanent bounce and a complaint, but not a transient bounce or a delivery', async () => {
    const { prisma, service } = build();
    await service.handleDeliveryEvent({
      type: 'bounced',
      providerMessageId: 'e1',
      recipients: ['x@y.com'],
      bounceType: 'Permanent',
    });
    expect(prisma.emailSuppression.upsert).toHaveBeenCalledTimes(1);
    await service.handleDeliveryEvent({
      type: 'complained',
      providerMessageId: 'e2',
      recipients: ['x@y.com', 'z@y.com'],
    });
    expect(prisma.emailSuppression.upsert).toHaveBeenCalledTimes(3);
    prisma.emailSuppression.upsert.mockClear();
    await service.handleDeliveryEvent({
      type: 'bounced',
      providerMessageId: 'e3',
      recipients: ['x@y.com'],
      bounceType: 'Transient',
    });
    await service.handleDeliveryEvent({
      type: 'delivered',
      providerMessageId: 'e4',
      recipients: ['x@y.com'],
    });
    expect(prisma.emailSuppression.upsert).not.toHaveBeenCalled();
  });

  it('[BE-EMAIL-033] {EmailSuppressionService.handleDeliveryEvent} updates the send log, and a late delivered never overwrites a bounce', async () => {
    const { prisma, service } = build();
    await service.handleDeliveryEvent({
      type: 'delivered',
      providerMessageId: 'e1',
      recipients: ['x@y.com'],
    });
    expect(prisma.emailLog.updateMany).toHaveBeenCalledWith({
      where: {
        provider_message_id: 'e1',
        status: { in: ['SENT', 'DELIVERED'] },
      },
      data: { status: 'DELIVERED', error: null },
    });
    await service.handleDeliveryEvent({
      type: 'bounced',
      providerMessageId: 'e1',
      recipients: [],
      bounceType: 'Transient',
    });
    expect(prisma.emailLog.updateMany).toHaveBeenLastCalledWith({
      where: { provider_message_id: 'e1' },
      data: { status: 'BOUNCED', error: null },
    });
  });

  it('[BE-EMAIL-034] {EmailSuppressionService.listFlaggedAdmins} is empty with no suppressions and skips the admin queries', async () => {
    const { prisma, service } = build();
    await expect(service.listFlaggedAdmins()).resolves.toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('[BE-EMAIL-035] {EmailSuppressionService.remove} reports whether a row was removed', async () => {
    const { prisma, service } = build();
    prisma.emailSuppression.deleteMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await expect(service.remove(3)).resolves.toBe(true);
    await expect(service.remove(4)).resolves.toBe(false);
  });
});
