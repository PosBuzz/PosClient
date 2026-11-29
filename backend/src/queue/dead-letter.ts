import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { AnyQueueName, DeadLetterRecord } from './queue-registry';

/** True when BullMQ will not run this job again: the attempts are used up, or the processor threw UnrecoverableError. */
export function isFinalFailure(
  job: Pick<Job, 'attemptsMade' | 'opts'>,
  error: Error,
): boolean {
  return (
    error instanceof UnrecoverableError ||
    job.attemptsMade >= (job.opts.attempts ?? 1)
  );
}

/** The record kept in `system.dead-letter` for a job that failed for good. */
export function deadLetterRecord(
  queue: AnyQueueName,
  job: Pick<Job, 'id' | 'name' | 'data' | 'attemptsMade'>,
  error: Error,
  now: Date = new Date(),
): DeadLetterRecord {
  return {
    queue,
    job_id: job.id ?? null,
    job_name: job.name,
    attempts_made: job.attemptsMade,
    failed_reason: error.message.slice(0, 1000),
    failed_at: now.toISOString(),
    data: job.data,
  };
}

/** One dead-letter record per failed job, however many times the failure is reported. */
export function deadLetterKey(queue: AnyQueueName, jobId: string | undefined) {
  return `dead:${queue}:${jobId ?? 'unknown'}`;
}
