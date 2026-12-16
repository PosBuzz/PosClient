/**
 * Business events written to the outbox in the same transaction as the change they describe (PLAN section 20.2).
 * Payloads carry identifiers and the few facts a consumer needs to decide what to do; the consumer re-reads the
 * database for the rest, so a payload never goes stale and never holds personal data beyond ids.
 *
 * TODO(Step 3/4): the sales, returns, customer and payment code does not record these yet. Step 3/4 adds
 * `outbox.record(tx, …)` inside the existing sale transaction, with a rollback test for each call site.
 */
export const OUTBOX_EVENT_TYPES = [
  'sale.created',
  'sale.returned',
  'online_order.status_changed',
  'online_order.placed',
  'customer.created',
  'payment.paid',
  'sms.balance_low',
  'conversion.purchase',
] as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

export interface OutboxPayloads {
  'sale.created': {
    sale_id: number;
    branch_id: number;
    customer_id: number | null;
    is_online_order: boolean;
  };
  'sale.returned': {
    return_id: number;
    sale_id: number;
    branch_id: number;
    customer_id: number | null;
  };
  'online_order.status_changed': {
    sale_id: number;
    from_status: string | null;
    to_status: string;
  };
  /** A web order was placed (PENDING, stock held); it counts as a sale only once confirmed (D-091) */
  'online_order.placed': {
    sale_id: number;
    branch_id: number;
    customer_id: number | null;
  };
  'customer.created': {
    customer_id: number;
  };
  /** Money was recorded on a web order (a gateway verified it, or staff verified a send-money payment) */
  'payment.paid': {
    sale_id: number;
    payment_id: number;
    method: string;
  };
  /** A web order's server-side Purchase is due (Step 10); the personal data stays in the database */
  'conversion.purchase': {
    sale_id: number;
    conversion_id: number;
  };
  /** A shop's credit fell below its low-balance threshold (PLAN section 22.2); amounts are whole poisha */
  'sms.balance_low': {
    channel: string;
    balance_poisha: number;
    threshold_poisha: number;
  };
}

/** The kind of row each event is about, kept in `aggregate_type` */
export const OUTBOX_AGGREGATE_TYPES: Record<OutboxEventType, string> = {
  'sale.created': 'sale',
  'sale.returned': 'return',
  'online_order.status_changed': 'sale',
  'online_order.placed': 'sale',
  'customer.created': 'customer',
  'payment.paid': 'payment',
  'sms.balance_low': 'credit',
  'conversion.purchase': 'sale',
};

/**
 * The queue each event is published to. One queue per event for now; Step 3/4 re-routes (for example the invoice
 * SMS) and may turn this into a list when one event feeds two consumers.
 */
/** The queues outbox events can be published to (their jobs carry OutboxJobData) */
export type OutboxQueueName =
  | 'automation.evaluate'
  | 'payment.reconcile'
  | 'conversion.send';

export const OUTBOX_EVENT_QUEUE: Record<OutboxEventType, OutboxQueueName> = {
  'sale.created': 'automation.evaluate',
  'sale.returned': 'automation.evaluate',
  'online_order.status_changed': 'automation.evaluate',
  'online_order.placed': 'automation.evaluate',
  'customer.created': 'automation.evaluate',
  // Routed with the other order events since D-111: the order-message handler listens here for the first payment of an order
  'payment.paid': 'automation.evaluate',
  'sms.balance_low': 'automation.evaluate',
  'conversion.purchase': 'conversion.send',
};

export type OutboxEventInput = {
  [T in OutboxEventType]: {
    consumerId: number;
    type: T;
    /** The id of the sale, return, customer or payment the event is about */
    aggregateId: number | string;
    payload: OutboxPayloads[T];
    /**
     * Unique per real-world occurrence, for example `sale.created:<sale_id>` or `sale.returned:<return_id>`. Recording
     * the same key twice is refused by the database, and it becomes the queue job id downstream.
     */
    idempotencyKey: string;
  };
}[OutboxEventType];

export function isOutboxEventType(value: string): value is OutboxEventType {
  return (OUTBOX_EVENT_TYPES as readonly string[]).includes(value);
}

/** Longest the relay waits before retrying a failed publish */
export const OUTBOX_MAX_BACKOFF_MS = 5 * 60_000;
const OUTBOX_BASE_BACKOFF_MS = 1000;

/** Delay before attempt number `attempts + 1`: 1 s, 2 s, 4 s … capped at 5 minutes. `attempts` counts failures so far (>= 1). */
export function outboxBackoffMs(attempts: number): number {
  const exponent = Math.min(Math.max(attempts, 1) - 1, 20);
  return Math.min(
    OUTBOX_BASE_BACKOFF_MS * 2 ** exponent,
    OUTBOX_MAX_BACKOFF_MS,
  );
}

/** Published events are deleted after this many days (PLAN section 20.3) */
export const OUTBOX_RETENTION_DAYS = 7;
