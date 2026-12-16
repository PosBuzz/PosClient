import { Injectable } from '@nestjs/common';
import { QueueService } from '../queue/queue.service';
import { OutboxJobData } from '../queue/queue-registry';
import {
  OUTBOX_EVENT_QUEUE,
  OutboxEventType,
  isOutboxEventType,
} from './outbox-events';

/** A claimed outbox row, as the relay reads it */
export interface OutboxRow {
  id: bigint;
  consumer_id: number;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  idempotency_key: string;
  attempts: number;
  created_at: Date;
}

/** Where the relay sends an event. The default adds a queue job; tests substitute their own. */
export abstract class OutboxPublisher {
  /** True when the event type has a queue. An event without one can never be published (a code bug), so it is marked FAILED. */
  abstract canPublish(eventType: string): boolean;
  /** Must be safe to call twice for the same row: the relay can crash between publishing and committing. */
  abstract publish(row: OutboxRow): Promise<void>;
}

/**
 * Publishes to the queue mapped to the event type, with the job id derived from the idempotency key. A repeat of the
 * same row (a relay that died after publishing, before it committed) therefore adds nothing: BullMQ returns the job
 * it already holds.
 */
@Injectable()
export class QueueOutboxPublisher extends OutboxPublisher {
  constructor(private readonly queues: QueueService) {
    super();
  }

  canPublish(eventType: string): boolean {
    return isOutboxEventType(eventType);
  }

  async publish(row: OutboxRow): Promise<void> {
    const type = row.event_type as OutboxEventType;
    const queue = OUTBOX_EVENT_QUEUE[type];
    const data: OutboxJobData = {
      outbox_id: row.id.toString(),
      consumer_id: row.consumer_id,
      event_type: row.event_type,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      payload: row.payload,
      occurred_at: row.created_at.toISOString(),
    };
    await this.queues.enqueue(queue, row.event_type, data, {
      idempotencyKey: row.idempotency_key,
    });
  }
}
