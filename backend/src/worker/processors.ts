import { Job, Processor, UnrecoverableError } from 'bullmq';
import { OutboxRetentionService } from '../outbox/outbox-retention.service';
import { AnyQueueName, QUEUE_NAMES } from '../queue/queue-registry';

/** The queue → processor table of the worker. Later steps add their real processors here, one queue at a time. */
export type ProcessorMap = Partial<Record<AnyQueueName, Processor>>;
export const WORKER_PROCESSORS = Symbol('WORKER_PROCESSORS');

/** Name of the scheduled job on `system.maintenance` that deletes old published outbox events */
export const OUTBOX_RETENTION_JOB = 'outbox.retention';

/**
 * Consumes a job and does nothing with it. It exists so the local stack and the tests can watch an outbox event travel
 * Postgres → relay → queue → worker end to end before any real processor exists. It is registered only when
 * WORKER_NOOP_PROCESSORS=true; a worker without it leaves business jobs waiting in their queue.
 */
export const noopProcessor: Processor = async (job: Job) => ({
  noop: true,
  queue: job.queueName,
  job_id: job.id ?? null,
});

export function buildProcessors(options: {
  noop: boolean;
  retention: Pick<OutboxRetentionService, 'purgePublished'>;
}): ProcessorMap {
  const processors: ProcessorMap = {
    'system.maintenance': async (job: Job) => {
      if (job.name === OUTBOX_RETENTION_JOB) {
        return { deleted: await options.retention.purgePublished() };
      }
      throw new UnrecoverableError(`Unknown maintenance job: ${job.name}`);
    },
  };
  if (options.noop) {
    for (const queue of QUEUE_NAMES) processors[queue] = noopProcessor;
  }
  return processors;
}
