import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { errorMessage } from '../common/utils/error.util';
import { PrismaService } from '../prisma/prisma.service';
import { outboxBackoffMs } from './outbox-events';
import { OutboxPublisher, OutboxRow } from './outbox-publisher';

export interface RelayResult {
  claimed: number;
  published: number;
  /** Publishes that failed and were scheduled to retry */
  retried: number;
  /** Events with no queue, parked as FAILED */
  parked: number;
}

/** A failed publish's error, trimmed so one bad row cannot bloat the table */
const MAX_ERROR_LENGTH = 500;

/**
 * Moves committed outbox rows to the queues. It runs in the worker only.
 *
 * One batch is one database transaction: the rows are claimed with `FOR UPDATE SKIP LOCKED` (a second relay, or a
 * second worker replica, skips rows another relay holds instead of waiting or doubling them), each is published with
 * the queue job id taken from its idempotency key, and the outcome is written before the transaction commits.
 * If the process dies mid-batch the transaction rolls back, the rows stay PENDING and the next relay publishes them
 * again; the queue returns the job it already holds for a repeated id, so nothing is lost and nothing is duplicated.
 * A publish that throws leaves the row PENDING with a later `available_at` (exponential backoff, capped at 5 minutes,
 * never given up on: Redis may be down for hours).
 */
@Injectable()
export class OutboxRelayService {
  private readonly logger = new Logger(OutboxRelayService.name);
  private running = false;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(
    private readonly prisma: PrismaService,
    private readonly publisher: OutboxPublisher,
    private readonly config: ConfigService,
  ) {}

  /** Publishes one batch. `now` is the clock for `available_at` (tests move it). */
  async runOnce(now: Date = new Date()): Promise<RelayResult> {
    const batch = this.config.outboxRelayBatchSize;
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT id, consumer_id, event_type, aggregate_type, aggregate_id, payload,
                 idempotency_key, attempts, created_at
          FROM outbox_events
          WHERE status = 'PENDING'::"OutboxStatus" AND available_at <= ${now}
          ORDER BY id
          LIMIT ${batch}
          FOR UPDATE SKIP LOCKED`;
        const result: RelayResult = {
          claimed: rows.length,
          published: 0,
          retried: 0,
          parked: 0,
        };
        const publishable: OutboxRow[] = [];
        for (const row of rows) {
          if (this.publisher.canPublish(row.event_type)) {
            publishable.push(row);
          } else {
            result.parked++;
            await this.markFailed(
              tx,
              row,
              'No queue is mapped to this event type.',
            );
          }
        }
        const outcomes = await Promise.allSettled(
          publishable.map((row) => this.publisher.publish(row)),
        );
        const done: bigint[] = [];
        for (const [index, outcome] of outcomes.entries()) {
          const row = publishable[index];
          if (outcome.status === 'fulfilled') {
            done.push(row.id);
          } else {
            result.retried++;
            await this.markRetry(tx, row, outcome.reason, now);
          }
        }
        if (done.length) {
          result.published = done.length;
          await tx.$executeRaw`
            UPDATE outbox_events
            SET status = 'PUBLISHED'::"OutboxStatus", published_at = ${now},
                attempts = attempts + 1, last_error = NULL
            WHERE id IN (${Prisma.join(done)})`;
        }
        return result;
      },
      // The batch holds row locks while it talks to Redis, so it gets more than Prisma's 5 s default
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  /** Starts the polling loop. It runs batches back to back while there is work, and sleeps `OUTBOX_RELAY_POLL_MS` when idle. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.poll();
  }

  /** Stops polling and waits for the batch in flight to commit. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.loop = undefined;
  }

  private async poll(): Promise<void> {
    while (this.running) {
      let busy = false;
      try {
        const result = await this.runOnce();
        busy = result.claimed >= this.config.outboxRelayBatchSize;
      } catch (error) {
        // For example: Postgres restarting, or the table not migrated yet. The next pass tries again.
        this.logger.warn(`Outbox relay pass failed: ${errorMessage(error)}`);
      }
      if (!busy && this.running) {
        await this.sleep(this.config.outboxRelayPollMs);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async markRetry(
    tx: Prisma.TransactionClient,
    row: OutboxRow,
    reason: unknown,
    now: Date,
  ): Promise<void> {
    const attempts = row.attempts + 1;
    const availableAt = new Date(now.getTime() + outboxBackoffMs(attempts));
    await tx.$executeRaw`
      UPDATE outbox_events
      SET attempts = ${attempts}, available_at = ${availableAt},
          last_error = ${errorMessage(reason).slice(0, MAX_ERROR_LENGTH)}
      WHERE id = ${row.id}`;
  }

  private async markFailed(
    tx: Prisma.TransactionClient,
    row: OutboxRow,
    message: string,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE outbox_events
      SET status = 'FAILED'::"OutboxStatus", attempts = attempts + 1, last_error = ${message}
      WHERE id = ${row.id}`;
  }
}
