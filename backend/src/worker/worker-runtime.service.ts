import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { errorMessage } from '../common/utils/error.util';
import { ConfigService } from '../config/config.service';
import { OutboxRelayService } from '../outbox/outbox-relay.service';
import {
  deadLetterKey,
  deadLetterRecord,
  isFinalFailure,
} from '../queue/dead-letter';
import { QueueService } from '../queue/queue.service';
import { QueueUnavailableError } from '../queue/queue.errors';
import { redisOptions } from '../queue/redis-connection';
import { AnyQueueName, QUEUE_SETTINGS } from '../queue/queue-registry';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_SECONDS,
  heartbeatKey,
} from './heartbeat';
import {
  CAMPAIGN_TICK_JOB,
  DLR_POLL_JOB,
  DOMAIN_POLL_JOB,
  noopProcessor,
  ONLINE_HOLD_EXPIRY_JOB,
  OUTBOX_RETENTION_JOB,
  PAYMENT_RECONCILE_JOB,
  ProcessorMap,
  SMS_DAILY_STATS_JOB,
  SMS_FREE_CREDIT_JOB,
  SMS_LOG_RETENTION_JOB,
  SMS_MASTER_MONITOR_JOB,
  SMS_VERIFY_LEDGER_JOB,
  WORKER_PROCESSORS,
} from './processors';

/** The retention scheduler runs daily at 03:30 Dhaka time (PLAN section 20.3), whatever the server's own time zone. */
export const OUTBOX_RETENTION_SCHEDULE = {
  id: 'outbox-retention',
  pattern: '30 3 * * *',
  tz: 'Asia/Dhaka',
} as const;

/** Free monthly SMS credit is granted at 00:10 Dhaka time on the 1st (PLAN section 22.2); a repeat run grants nothing twice */
export const SMS_FREE_CREDIT_SCHEDULE = {
  id: 'sms-monthly-free-credit',
  pattern: '10 0 1 * *',
  tz: 'Asia/Dhaka',
} as const;

/**
 * SMS housekeeping (PLAN 20.3, 20.5 and 22.1, Step 3b), all Dhaka time: delivery reports every minute; the master-balance
 * monitor hourly; the daily roll-up hourly (recent days still change while reports arrive); the ledger check at 02:30; log
 * retention at 03:45.
 */
/** Web-order stock holds are checked every 10 minutes (PLAN 27.9); the limit itself is hours, so this only sets how late a release can be */
export const ONLINE_HOLD_EXPIRY_SCHEDULE = {
  id: 'online-hold-expiry',
  pattern: '*/10 * * * *',
  tz: 'Asia/Dhaka',
} as const;
/** Campaigns and automations are looked at every minute (PLAN 23, Step 7): due runs start, delayed messages go out */
export const CAMPAIGN_TICK_SCHEDULE = {
  id: 'campaigns-tick',
  everyMs: 60_000,
} as const;
/**
 * Open online payments are looked at every minute; which are due follows the schedule of `RECHECK_AFTER_MS` (from about
 * 2 minutes to 24 hours, PLAN 13.2)
 */
export const PAYMENT_RECONCILE_SCHEDULE = {
  id: 'payments-reconcile',
  pattern: '* * * * *',
  tz: 'Asia/Dhaka',
} as const;
/** Custom domains waiting for DNS are looked at every minute; the job itself decides which are due */
export const DOMAIN_POLL_SCHEDULE = {
  id: 'store-domains-poll',
  everyMs: 60_000,
} as const;
export const DLR_POLL_SCHEDULE = { id: 'dlr-poll', everyMs: 60_000 } as const;
export const SMS_MAINTENANCE_SCHEDULES = [
  {
    id: 'sms-master-monitor',
    pattern: '5 * * * *',
    job: SMS_MASTER_MONITOR_JOB,
  },
  { id: 'sms-daily-stats', pattern: '20 * * * *', job: SMS_DAILY_STATS_JOB },
  {
    id: 'sms-verify-ledger',
    pattern: '30 2 * * *',
    job: SMS_VERIFY_LEDGER_JOB,
  },
  {
    id: 'sms-log-retention',
    pattern: '45 3 * * *',
    job: SMS_LOG_RETENTION_JOB,
  },
] as const;

/**
 * The worker process: one BullMQ Worker per queue that has a processor, the outbox relay, the retention scheduler and a
 * heartbeat. It exists only in WorkerModule (src/worker.ts), never in the API.
 */
@Injectable()
export class WorkerRuntimeService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(WorkerRuntimeService.name);
  private readonly workers: Worker[] = [];
  private heartbeat?: NodeJS.Timeout;
  private heartbeatRedis?: IORedis;
  private readonly workerId = `${hostname()}.${process.pid}`;
  private draining?: Promise<void>;

  constructor(
    private readonly config: ConfigService,
    private readonly queues: QueueService,
    private readonly relay: OutboxRelayService,
    @Inject(WORKER_PROCESSORS) private readonly processors: ProcessorMap,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.redisEnabled) {
      throw new QueueUnavailableError(
        'The worker needs Redis. Set REDIS_ENABLED=true (and REDIS_HOST / REDIS_PORT) and start it again.',
      );
    }
    for (const [name, processor] of Object.entries(this.processors) as [
      AnyQueueName,
      NonNullable<ProcessorMap[AnyQueueName]>,
    ][]) {
      const worker = new Worker(name, processor, {
        connection: redisOptions(this.config, 'worker'),
        prefix: this.config.queuePrefix,
        concurrency: QUEUE_SETTINGS[name].concurrency,
      });
      worker.on('error', (error) =>
        this.logger.error(`Worker ${name}: ${errorMessage(error)}`),
      );
      worker.on('failed', (job, error) => {
        if (job && isFinalFailure(job, error)) {
          void this.deadLetter(name, job, error);
        }
      });
      this.workers.push(worker);
    }
    await Promise.all(this.workers.map((worker) => worker.waitUntilReady()));
    await this.queues.getQueue('system.maintenance').upsertJobScheduler(
      OUTBOX_RETENTION_SCHEDULE.id,
      {
        pattern: OUTBOX_RETENTION_SCHEDULE.pattern,
        tz: OUTBOX_RETENTION_SCHEDULE.tz,
      },
      { name: OUTBOX_RETENTION_JOB, data: {} },
    );
    await this.queues.getQueue('system.maintenance').upsertJobScheduler(
      SMS_FREE_CREDIT_SCHEDULE.id,
      {
        pattern: SMS_FREE_CREDIT_SCHEDULE.pattern,
        tz: SMS_FREE_CREDIT_SCHEDULE.tz,
      },
      { name: SMS_FREE_CREDIT_JOB, data: {} },
    );
    for (const schedule of SMS_MAINTENANCE_SCHEDULES) {
      await this.queues
        .getQueue('system.maintenance')
        .upsertJobScheduler(
          schedule.id,
          { pattern: schedule.pattern, tz: 'Asia/Dhaka' },
          { name: schedule.job, data: {} },
        );
    }
    await this.queues.getQueue('system.maintenance').upsertJobScheduler(
      ONLINE_HOLD_EXPIRY_SCHEDULE.id,
      {
        pattern: ONLINE_HOLD_EXPIRY_SCHEDULE.pattern,
        tz: ONLINE_HOLD_EXPIRY_SCHEDULE.tz,
      },
      { name: ONLINE_HOLD_EXPIRY_JOB, data: {} },
    );
    await this.queues
      .getQueue('system.maintenance')
      .upsertJobScheduler(
        DOMAIN_POLL_SCHEDULE.id,
        { every: DOMAIN_POLL_SCHEDULE.everyMs },
        { name: DOMAIN_POLL_JOB, data: {} },
      );
    // The tick only exists where campaigns are really wired (a no-op worker has nothing to start)
    if (
      this.processors['campaign.expand'] &&
      this.processors['campaign.expand'] !== noopProcessor
    ) {
      await this.queues
        .getQueue('system.maintenance')
        .upsertJobScheduler(
          CAMPAIGN_TICK_SCHEDULE.id,
          { every: CAMPAIGN_TICK_SCHEDULE.everyMs },
          { name: CAMPAIGN_TICK_JOB, data: {} },
        );
    }
    await this.queues.getQueue('system.maintenance').upsertJobScheduler(
      PAYMENT_RECONCILE_SCHEDULE.id,
      {
        pattern: PAYMENT_RECONCILE_SCHEDULE.pattern,
        tz: PAYMENT_RECONCILE_SCHEDULE.tz,
      },
      { name: PAYMENT_RECONCILE_JOB, data: {} },
    );
    if (this.processors['dlr.poll']) {
      await this.queues
        .getQueue('dlr.poll')
        .upsertJobScheduler(
          DLR_POLL_SCHEDULE.id,
          { every: DLR_POLL_SCHEDULE.everyMs },
          { name: DLR_POLL_JOB, data: {} },
        );
    }
    this.relay.start();
    await this.startHeartbeat();
    this.logger.log(
      `Worker ${this.workerId} is running: ${this.workers.length} queue(s), outbox relay on, retention at ${OUTBOX_RETENTION_SCHEDULE.pattern} ${OUTBOX_RETENTION_SCHEDULE.tz}.`,
    );
  }

  /**
   * Stops taking new work and waits for what is running: the relay's batch finishes and commits, and each queue
   * worker finishes its active jobs (BullMQ `Worker.close`). After `WORKER_SHUTDOWN_TIMEOUT_MS` it stops waiting;
   * BullMQ then lets another worker pick the unfinished jobs up as stalled. Safe to call twice.
   */
  drain(): Promise<void> {
    this.draining ??= this.doDrain();
    return this.draining;
  }

  onModuleDestroy(): Promise<void> {
    return this.drain();
  }

  private async doDrain(): Promise<void> {
    this.logger.log('Draining: no new work is taken.');
    if (this.heartbeat) clearInterval(this.heartbeat);
    await this.relay.stop();
    const closing = Promise.all(this.workers.map((worker) => worker.close()));
    const timedOut = await Promise.race([
      closing.then(() => false),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(
          () => resolve(true),
          this.config.workerShutdownTimeoutMs,
        );
        timer.unref();
      }),
    ]);
    if (timedOut) {
      this.logger.warn(
        'Running jobs did not finish in time; stopping them. Another worker will pick them up.',
      );
      await Promise.all(this.workers.map((worker) => worker.close(true)));
    }
    if (this.heartbeatRedis) {
      await this.heartbeatRedis
        .del(heartbeatKey(this.config.redisPrefix, this.workerId))
        .catch(() => undefined);
      this.heartbeatRedis.disconnect();
    }
    this.logger.log('Drained.');
  }

  private async deadLetter(
    queue: AnyQueueName,
    job: Parameters<typeof deadLetterRecord>[1],
    error: Error,
  ): Promise<void> {
    try {
      await this.queues.enqueue(
        'system.dead-letter',
        'dead-letter',
        deadLetterRecord(queue, job, error),
        { idempotencyKey: deadLetterKey(queue, job.id) },
      );
      this.logger.error(
        `Job ${job.id ?? '?'} on ${queue} failed for good: ${error.message}`,
      );
    } catch (failure) {
      this.logger.error(
        `Could not record dead job ${job.id ?? '?'} of ${queue}: ${errorMessage(failure)}`,
      );
    }
  }

  private async startHeartbeat(): Promise<void> {
    // The first beat runs before the socket is ready, so unlike the producer connections this one may queue commands
    this.heartbeatRedis = new IORedis({
      ...redisOptions(this.config, 'producer'),
      enableOfflineQueue: true,
    });
    this.heartbeatRedis.on('error', () => undefined);
    const beat = async () => {
      try {
        await this.heartbeatRedis?.set(
          heartbeatKey(this.config.redisPrefix, this.workerId),
          new Date().toISOString(),
          'EX',
          HEARTBEAT_TTL_SECONDS,
        );
        const file = this.config.workerHeartbeatFile;
        if (file) await writeFile(file, new Date().toISOString());
      } catch (error) {
        this.logger.warn(`Heartbeat failed: ${errorMessage(error)}`);
      }
    };
    await beat();
    this.heartbeat = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref();
  }
}
