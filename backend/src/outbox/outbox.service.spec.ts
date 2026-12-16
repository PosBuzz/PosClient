import type { Prisma } from '@prisma/client';
import { OutboxService } from './outbox.service';

describe('OutboxService', () => {
  const service = new OutboxService();
  const event = {
    consumerId: 4,
    type: 'sale.created' as const,
    aggregateId: 77,
    idempotencyKey: 'sale.created:77',
    payload: {
      sale_id: 77,
      branch_id: 2,
      customer_id: 9,
      is_online_order: true,
    },
  };

  it('[BE-OBX-006] {OutboxService.record} (happy-path) writes one row through the caller transaction client', async () => {
    const create = jest.fn().mockResolvedValue({ id: 12n });
    const tx = {
      outboxEvent: { create },
    } as unknown as Prisma.TransactionClient;
    await expect(service.record(tx, event)).resolves.toBe(12n);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        consumer_id: 4,
        event_type: 'sale.created',
        aggregate_type: 'sale',
        aggregate_id: '77',
        payload: event.payload,
        idempotency_key: 'sale.created:77',
      }),
      select: { id: true },
    });
  });

  it('[BE-OBX-007] {OutboxService.record} (failure) refuses the root Prisma client, because that write would survive a rollback', async () => {
    const create = jest.fn();
    const root = {
      $transaction: jest.fn(),
      outboxEvent: { create },
    } as unknown as Prisma.TransactionClient;
    await expect(service.record(root, event)).rejects.toThrow(
      'must be called with the transaction client',
    );
    expect(create).not.toHaveBeenCalled();
  });
});
