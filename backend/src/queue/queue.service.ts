import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { Queue as BullQueue } from 'bullmq';
import IORedis from 'ioredis';
import { ConfigService } from '../config/config.service';
import { errorMessage } from '../common/utils/error.util';
import { QueueUnavailableError } from './queue.errors';
import { redisOptions } from './redis-connection';
import {
  AnyQueueName,
  QUEUE_NAMES,
  QueueName,
  QueuePayloads,
  defaultJobOptions,
  jobIdFromKey,
} from './queue-registry';

/** Builds the BullMQ queue object; replaced in unit tests so they need no Redis. */
export const QUEUE_FACTORY = Symbol('QUEUE_FACTORY');
export type QueueFactory = (
  name: AnyQueueName,
  connection: IORedis,
  prefix: string,
) => Queue;

export const bullQueueFactory: QueueFactory = (name, connection, prefix) =>
  new BullQueue(name, {
    connection,
    prefix,
    defaultJobOptions: defaultJobOptions(name),
  });

export interface EnqueueOptions {
  /**
   * The key that makes adding the same work twice harmless (`invoice:<sale_id>:sms`). It becomes the BullMQ job id,
   * so a second add with the same key while the first job is still held returns the first job instead of a copy.
   */
  idempotencyKey: string;
  /** Wait this long before the job can run */
  delayMs?: number;
  /** 1 (first) up to 2,097,152; jobs without one run in the order they were added */
  priority?: number;
}

export interface EnqueueResult {
  jobId: string;
  /** True when a job with this key already existed (a best-effort answer: another add may land between the check and the add) */
  duplicate: boolean;
}

export type QueueCounts = Record<
  'waiting' | 'active' | 'delayed' | 'failed' | 'completed',
  number
>;

/**
 * Adds jobs. It lives in the API and in the worker; it never runs a job (processors exist only in the worker, see
 * src/worker). With REDIS_ENABLED=false nothing here opens a connection and `enqueue` throws QueueUnavailableError,
 * so code that must not lose work records an outbox event instead (src/outbox).
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private connection?: IORedis;
  private readonly queues = new Map<AnyQueueName, Queue>();

  constructor(
    private readonly config: ConfigService,
    @Inject(QUEUE_FACTORY) private readonly factory: QueueFactory,
  ) {}

  /** False when REDIS_ENABLED=false: the rest of this class then refuses to work. */
  isEnabled(): boolean {
    return this.config.redisEnabled;
  }

  /** The queue object, created on first use over one Redis connection shared by all queues of this process. */
  getQueue(name: AnyQueueName): Queue {
    if (!this.isEnabled()) throw new QueueUnavailableError();
    let queue = this.queues.get(name);
    if (!queue) {
      this.connection ??= this.openConnection();
      queue = this.factory(name, this.connection, this.config.queuePrefix);
      this.queues.set(name, queue);
    }
    return queue;
  }

  async enqueue<Q extends AnyQueueName>(
    queueName: Q,
    jobName: string,
    data: QueuePayloads[Q],
    options: EnqueueOptions,
  ): Promise<EnqueueResult> {
    const jobId = jobIdFromKey(options.idempotencyKey);
    const queue = this.getQueue(queueName);
    const existing = await queue.getJob(jobId);
    const jobOptions: JobsOptions = { jobId };
    if (options.delayMs) jobOptions.delay = options.delayMs;
    if (options.priority) jobOptions.priority = options.priority;
    await queue.add(jobName, data, jobOptions);
    return { jobId, duplicate: Boolean(existing) };
  }

  /** Job counts of every business queue, for health and the local dashboard. */
  async counts(): Promise<Record<QueueName, QueueCounts>> {
    const result = {} as Record<QueueName, QueueCounts>;
    for (const name of QUEUE_NAMES) {
      const counts = await this.getQueue(name).getJobCounts(
        'waiting',
        'active',
        'delayed',
        'failed',
        'completed',
      );
      result[name] = {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        completed: counts.completed ?? 0,
      };
    }
    return result;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled(
      [...this.queues.values()].map((queue) => queue.close()),
    );
    this.queues.clear();
    const connection = this.connection;
    this.connection = undefined;
    if (connection) {
      await connection.quit().catch((error) => {
        this.logger.warn(`Closing Redis failed: ${errorMessage(error)}`);
        connection.disconnect();
      });
    }
  }

  private openConnection(): IORedis {
    const connection = new IORedis(redisOptions(this.config, 'producer'));
    // An unreachable Redis is reported by the call that needs it; this keeps ioredis from logging every retry as an unhandled event
    connection.on('error', () => undefined);
    return connection;
  }
}
