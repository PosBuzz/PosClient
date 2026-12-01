import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OUTBOX_AGGREGATE_TYPES, OutboxEventInput } from './outbox-events';

/**
 * The write itself, for code that has no service to inject (a plain function over the caller's transaction): the same rule
 * as `OutboxService.record`, which calls it.
 */
export async function writeOutboxEvent(
  tx: Prisma.TransactionClient,
  event: OutboxEventInput,
): Promise<bigint> {
  // The root PrismaClient has $transaction; the client Prisma hands to an interactive transaction does not.
  if (typeof (tx as { $transaction?: unknown }).$transaction === 'function') {
    throw new Error(
      'OutboxService.record must be called with the transaction client of the change it describes, not the root Prisma client.',
    );
  }
  const row = await tx.outboxEvent.create({
    data: {
      consumer_id: event.consumerId,
      event_type: event.type,
      aggregate_type: OUTBOX_AGGREGATE_TYPES[event.type],
      aggregate_id: String(event.aggregateId),
      payload: event.payload,
      idempotency_key: event.idempotencyKey,
      available_at: new Date(),
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Writes business events to the outbox. The only way in is `record`, and it takes the caller's transaction client:
 * the event is committed or rolled back together with the change it describes. A relay in the worker publishes the
 * committed rows to the queues (OutboxRelayService).
 */
@Injectable()
export class OutboxService {
  /**
   * Adds one event to the transaction `tx`. Returns the new row's id.
   *
   * It throws when given the root client instead of a transaction client, because a write made outside the caller's
   * transaction would survive a rollback (the exact bug the outbox exists to prevent). The database refuses a
   * second event with the same idempotency key (unique violation), which aborts the caller's transaction too.
   */
  record(
    tx: Prisma.TransactionClient,
    event: OutboxEventInput,
  ): Promise<bigint> {
    return writeOutboxEvent(tx, event);
  }
}
