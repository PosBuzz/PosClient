import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_QUEUE,
  OUTBOX_EVENT_TYPES,
  OUTBOX_MAX_BACKOFF_MS,
  OUTBOX_RETENTION_DAYS,
  OutboxEventInput,
  isOutboxEventType,
  outboxBackoffMs,
} from './outbox-events';
import { QUEUE_NAMES } from '../queue/queue-registry';

describe('outbox event definitions', () => {
  it('[BE-OBX-001] the event types of the plan exist, each with an aggregate type and a queue', () => {
    expect([...OUTBOX_EVENT_TYPES]).toEqual([
      'sale.created',
      'sale.returned',
      'online_order.status_changed',
      'online_order.placed',
      'customer.created',
      'payment.paid',
      'sms.balance_low',
      'conversion.purchase',
    ]);
    for (const type of OUTBOX_EVENT_TYPES) {
      expect(OUTBOX_AGGREGATE_TYPES[type]).toMatch(/^[a-z]+$/);
      expect(QUEUE_NAMES).toContain(OUTBOX_EVENT_QUEUE[type]);
    }
  });

  it('[BE-OBX-002] isOutboxEventType accepts only the defined types', () => {
    expect(isOutboxEventType('sale.created')).toBe(true);
    expect(isOutboxEventType('sale.deleted')).toBe(false);
  });

  it('[BE-OBX-003] the retry delay doubles from 1 s and stops at 5 minutes', () => {
    expect([1, 2, 3, 4, 5].map(outboxBackoffMs)).toEqual([
      1000, 2000, 4000, 8000, 16000,
    ]);
    expect(outboxBackoffMs(0)).toBe(1000);
    expect(outboxBackoffMs(12)).toBe(OUTBOX_MAX_BACKOFF_MS);
    expect(outboxBackoffMs(10_000)).toBe(OUTBOX_MAX_BACKOFF_MS);
  });

  it('[BE-OBX-004] published events are kept for seven days', () => {
    expect(OUTBOX_RETENTION_DAYS).toBe(7);
  });

  it('[BE-OBX-005] each event type carries its own typed payload', () => {
    const events: OutboxEventInput[] = [
      {
        consumerId: 1,
        type: 'sale.created',
        aggregateId: 10,
        idempotencyKey: 'sale.created:10',
        payload: {
          sale_id: 10,
          branch_id: 1,
          customer_id: null,
          is_online_order: false,
        },
      },
      {
        consumerId: 1,
        type: 'payment.paid',
        aggregateId: 3,
        idempotencyKey: 'payment.paid:3',
        payload: { sale_id: 10, payment_id: 3, method: 'CASH' },
      },
    ];
    // A wrong payload for a type is a compile error: this line is the proof
    // @ts-expect-error payment.paid does not accept a sale.created payload
    const wrong: OutboxEventInput = {
      ...events[1],
      payload: events[0].payload,
    };
    expect(events.map((event) => event.type)).toEqual([
      'sale.created',
      'payment.paid',
    ]);
    expect(wrong.type).toBe('payment.paid');
  });
});
