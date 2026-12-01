/**
 * The queues of the worker process (docs/online-store/PLAN.md section 20.1) and their settings.
 *
 * This file is plain data and pure functions so it can be tested without Redis. Nothing here opens a connection.
 *
 * Retry and dead-letter strategy (the same for every queue, tuned per queue below):
 * - A failed attempt is retried with exponential backoff: wait `backoffMs`, then twice that, then four times, and so on.
 * - When the last attempt fails the job stays in the queue's own BullMQ "failed" set for `keepFailed` (so it can be
 *   inspected and retried with `job.retry()`), and the worker also copies a record to the shared `system.dead-letter`
 *   queue (see dead-letter.ts) that keeps the failure for 30 days and is the one place to look for lost work.
 * - Completed jobs are kept briefly (`keepCompleted`). BullMQ ignores a job added with the id of a job it still holds, so
 *   this window is the first line of defence against duplicates; the authority is always the unique key in the database
 *   (for example `message_logs.idempotency_key`).
 */

import type { EmailJobData } from '../email/email.types';

/** The business queues, in the order of the plan. Adding one is a code change on purpose. */
export const QUEUE_NAMES = [
  'sms.transactional',
  'sms.promotional',
  'email.transactional',
  'email.campaign',
  'campaign.expand',
  'automation.evaluate',
  'dlr.poll',
  'payment.reconcile',
  'domain.poll',
  'stock-hold.expire',
  'webhook.process',
  'conversion.send',
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/** Internal queues: scheduled maintenance and the dead-letter record. They are not part of the business list. */
export const SYSTEM_QUEUE_NAMES = [
  'system.maintenance',
  'system.dead-letter',
] as const;
export type SystemQueueName = (typeof SYSTEM_QUEUE_NAMES)[number];

export type AnyQueueName = QueueName | SystemQueueName;

export const ALL_QUEUE_NAMES: readonly AnyQueueName[] = [
  ...QUEUE_NAMES,
  ...SYSTEM_QUEUE_NAMES,
];

export interface RetentionPolicy {
  /** Seconds a job is kept */
  age: number;
  /** At most this many jobs are kept */
  count: number;
}

export interface QueueSettings {
  /** Jobs one worker process runs at the same time for this queue */
  concurrency: number;
  /** Attempts in total, the first one included */
  attempts: number;
  /** Base delay of the exponential backoff, in ms */
  backoffMs: number;
  keepCompleted: RetentionPolicy;
  keepFailed: RetentionPolicy;
}

const HOUR = 3600;
const DAY = 24 * HOUR;

const settings = (
  concurrency: number,
  attempts: number,
  backoffMs: number,
  keepCompleted: RetentionPolicy = { age: DAY, count: 10_000 },
  keepFailed: RetentionPolicy = { age: 14 * DAY, count: 5_000 },
): QueueSettings => ({
  concurrency,
  attempts,
  backoffMs,
  keepCompleted,
  keepFailed,
});

/**
 * Per-queue tuning. Transactional messages get the most workers and the fastest first retry; campaign and promotional
 * work runs on its own queues so a 100,000-recipient campaign never waits behind (or in front of) an invoice SMS.
 */
export const QUEUE_SETTINGS: Record<AnyQueueName, QueueSettings> = {
  'sms.transactional': settings(20, 5, 5_000),
  'sms.promotional': settings(10, 3, 30_000),
  'email.transactional': settings(10, 5, 5_000),
  'email.campaign': settings(10, 3, 30_000),
  'campaign.expand': settings(2, 3, 60_000),
  'automation.evaluate': settings(5, 5, 10_000),
  'dlr.poll': settings(3, 5, 30_000),
  'payment.reconcile': settings(3, 8, 30_000),
  'domain.poll': settings(2, 10, 60_000),
  'stock-hold.expire': settings(2, 5, 10_000),
  'webhook.process': settings(10, 8, 5_000),
  // Conversions API: 1, 2, 4 ... 64 minutes, about two hours in all, well inside Meta's 7-day event window
  'conversion.send': settings(5, 8, 60_000),
  'system.maintenance': settings(1, 3, 60_000, { age: 7 * DAY, count: 100 }),
  // The record of a dead job is the thing we keep, so it is never trimmed by count before 30 days
  'system.dead-letter': {
    concurrency: 1,
    attempts: 1,
    backoffMs: 0,
    keepCompleted: { age: 30 * DAY, count: 100_000 },
    keepFailed: { age: 30 * DAY, count: 100_000 },
  },
};

export interface QueueJobDefaults {
  attempts: number;
  backoff: { type: 'exponential'; delay: number };
  removeOnComplete: RetentionPolicy;
  removeOnFail: RetentionPolicy;
}

/** BullMQ `defaultJobOptions` of a queue. */
export function defaultJobOptions(queue: AnyQueueName): QueueJobDefaults {
  const config = QUEUE_SETTINGS[queue];
  return {
    attempts: config.attempts,
    backoff: { type: 'exponential', delay: config.backoffMs },
    removeOnComplete: { ...config.keepCompleted },
    removeOnFail: { ...config.keepFailed },
  };
}

export function isQueueName(value: string): value is QueueName {
  return (QUEUE_NAMES as readonly string[]).includes(value);
}

/**
 * What each business queue's jobs carry. Steps 2 to 9 narrow their entry when they add the processor; until then a
 * job's data is any JSON object. The outbox relay's queues carry the envelope below.
 */
export type OutboxJobData = {
  outbox_id: string;
  consumer_id: number;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  occurred_at: string;
};
export type JsonObject = Record<string, unknown>;
export interface QueuePayloads {
  // Jobs of both SMS queues carry SmsJobData (`{ message_id }`, see sms/sms.types.ts); the entry stays a plain object
  // because the Step 1d queue tests add arbitrary payloads to these queues
  'sms.transactional': JsonObject;
  'sms.promotional': JsonObject;
  'email.transactional': EmailJobData;
  'email.campaign': EmailJobData;
  'campaign.expand': JsonObject;
  'automation.evaluate': OutboxJobData;
  'dlr.poll': JsonObject;
  'payment.reconcile': OutboxJobData;
  'domain.poll': JsonObject;
  'stock-hold.expire': JsonObject;
  'webhook.process': JsonObject;
  'conversion.send': OutboxJobData;
  'system.maintenance': JsonObject;
  'system.dead-letter': DeadLetterRecord;
}

/** What `system.dead-letter` keeps about a job that ran out of attempts */
export type DeadLetterRecord = {
  queue: AnyQueueName;
  job_id: string | null;
  job_name: string;
  attempts_made: number;
  failed_reason: string;
  failed_at: string;
  data: unknown;
};

/**
 * BullMQ refuses a custom job id that looks like an integer, or that contains `:` unless it has exactly three parts
 * ("Custom Id cannot contain :"). Idempotency keys in this system use colons freely (`invoice:<sale>:sms`,
 * `automation:<id>:<customer>:<date>`), so the key is encoded into a job id first. The encoding is reversible and
 * different keys never meet: `%` becomes `%25`, `:` becomes `%3A`, and an all-digit key gets a `%i` in front
 * (a real `%` is always `%25`, so `%i` cannot come from a key).
 */
export function jobIdFromKey(idempotencyKey: string): string {
  if (!idempotencyKey) throw new Error('An idempotency key is required.');
  const encoded = idempotencyKey.replace(/%/g, '%25').replace(/:/g, '%3A');
  return `${parseInt(encoded, 10)}` === encoded ? `%i${encoded}` : encoded;
}
