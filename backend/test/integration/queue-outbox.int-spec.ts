import type { INestApplicationContext } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@prisma/client';
import { Queue, UnrecoverableError } from 'bullmq';
import IORedis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { createTenant } from '../factories';
import { getPrisma, disconnect, resetDb } from '../helpers/db';
import { TestRedis, startTestRedis, until } from '../helpers/redis';
import type { OutboxEventInput } from '../../src/outbox/outbox-events';
import type { OutboxRow } from '../../src/outbox/outbox-publisher';

// Real Postgres (the harness database) and a real Redis (docker-compose.test.yml, or a throwaway container).
// Modules that read REDIS_ENABLED when they load are imported after the environment is set.

type Modules = {
  OutboxModule: typeof import('../../src/outbox/outbox.module').OutboxModule;
  OutboxService: typeof import('../../src/outbox/outbox.service').OutboxService;
  OutboxRelayService: typeof import('../../src/outbox/outbox-relay.service').OutboxRelayService;
  OutboxRetentionService: typeof import('../../src/outbox/outbox-retention.service').OutboxRetentionService;
  OutboxPublisher: typeof import('../../src/outbox/outbox-publisher').OutboxPublisher;
  QueueOutboxPublisher: typeof import('../../src/outbox/outbox-publisher').QueueOutboxPublisher;
  QueueService: typeof import('../../src/queue/queue.service').QueueService;
  QueueHealthService: typeof import('../../src/queue/queue-health.service').QueueHealthService;
  ConfigService: typeof import('../../src/config/config.service').ConfigService;
  ConfigModule: typeof import('../../src/config/config.module').ConfigModule;
  PrismaModule: typeof import('../../src/prisma/prisma.module').PrismaModule;
  WorkerModule: typeof import('../../src/worker/worker.module').WorkerModule;
  WorkerRuntimeService: typeof import('../../src/worker/worker-runtime.service').WorkerRuntimeService;
  OUTBOX_RETENTION_SCHEDULE: typeof import('../../src/worker/worker-runtime.service').OUTBOX_RETENTION_SCHEDULE;
  SMS_FREE_CREDIT_SCHEDULE: typeof import('../../src/worker/worker-runtime.service').SMS_FREE_CREDIT_SCHEDULE;
  DLR_POLL_SCHEDULE: typeof import('../../src/worker/worker-runtime.service').DLR_POLL_SCHEDULE;
  WORKER_PROCESSORS: typeof import('../../src/worker/processors').WORKER_PROCESSORS;
  heartbeatKey: typeof import('../../src/worker/heartbeat').heartbeatKey;
  jobIdFromKey: typeof import('../../src/queue/queue-registry').jobIdFromKey;
  deadLetterKey: typeof import('../../src/queue/dead-letter').deadLetterKey;
};

const DAY = 24 * 3600 * 1000;

describe('queues, outbox and worker (real Postgres + Redis)', () => {
  const db: PrismaClient = getPrisma();
  const prefix = `test_${randomUUID().slice(0, 8)}`;
  let redis: TestRedis;
  let probe: IORedis;
  let m: Modules;
  let consumerId: number;
  let seq = 0;
  const opened: INestApplicationContext[] = [];

  beforeAll(async () => {
    redis = await startTestRedis();
    Object.assign(process.env, {
      REDIS_ENABLED: 'true',
      REDIS_HOST: redis.host,
      REDIS_PORT: String(redis.port),
      REDIS_PREFIX: prefix,
      WORKER_NOOP_PROCESSORS: 'true',
      WORKER_SHUTDOWN_TIMEOUT_MS: '5000',
      OUTBOX_RELAY_BATCH_SIZE: '10',
      OUTBOX_RELAY_POLL_MS: '50',
    });
    m = {
      ...(await import('../../src/outbox/outbox.module')),
      ...(await import('../../src/outbox/outbox.service')),
      ...(await import('../../src/outbox/outbox-relay.service')),
      ...(await import('../../src/outbox/outbox-retention.service')),
      ...(await import('../../src/outbox/outbox-publisher')),
      ...(await import('../../src/queue/queue.service')),
      ...(await import('../../src/queue/queue-health.service')),
      ...(await import('../../src/config/config.service')),
      ...(await import('../../src/config/config.module')),
      ...(await import('../../src/prisma/prisma.module')),
      ...(await import('../../src/worker/worker.module')),
      ...(await import('../../src/worker/worker-runtime.service')),
      ...(await import('../../src/worker/processors')),
      ...(await import('../../src/worker/heartbeat')),
      ...(await import('../../src/queue/queue-registry')),
      ...(await import('../../src/queue/dead-letter')),
    };
    probe = new IORedis({ host: redis.host, port: redis.port });
    await resetDb();
    consumerId = (await createTenant(db)).consumer.id;
  });

  beforeEach(async () => {
    await db.outboxEvent.deleteMany();
    const keys = await probe.keys(`${prefix}*`);
    if (keys.length) await probe.del(...keys);
  });

  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  afterAll(async () => {
    const keys = await probe?.keys(`${prefix}*`);
    if (keys?.length) await probe.del(...keys);
    probe?.disconnect();
    await redis?.stop();
    await disconnect();
  });

  const event = (key: string): OutboxEventInput => ({
    consumerId,
    type: 'sale.created',
    aggregateId: ++seq,
    idempotencyKey: key,
    payload: {
      sale_id: seq,
      branch_id: 1,
      customer_id: null,
      is_online_order: false,
    },
  });

  async function insertEvents(count: number, tag = randomUUID().slice(0, 6)) {
    const keys: string[] = [];
    for (let i = 0; i < count; i++) {
      const key = `sale.created:${tag}:${i}`;
      keys.push(key);
      await db.outboxEvent.create({
        data: {
          consumer_id: consumerId,
          event_type: 'sale.created',
          aggregate_type: 'sale',
          aggregate_id: String(i),
          payload: { sale_id: i },
          idempotency_key: key,
        },
      });
    }
    return keys;
  }

  /** Nest context with the outbox, queue and Prisma providers only: no worker loop runs by itself. */
  async function outboxContext(): Promise<TestingModule> {
    const moduleRef = await Test.createTestingModule({
      imports: [m.ConfigModule, m.PrismaModule, m.OutboxModule],
    }).compile();
    await moduleRef.init();
    opened.push(moduleRef);
    return moduleRef;
  }

  const queueOf = (name: string) =>
    new Queue(name, {
      connection: { host: redis.host, port: redis.port },
      prefix: `${prefix}:bull`,
    });

  it('[BE-OBX-100] {OutboxService.record} (failure) a rolled-back transaction leaves no row, and a repeated key aborts the caller transaction', async () => {
    const outbox = (await outboxContext()).get(m.OutboxService);
    await expect(
      db.$transaction(async (tx) => {
        await outbox.record(tx, event('rollback:1'));
        throw new Error('the sale failed after the event was recorded');
      }),
    ).rejects.toThrow('the sale failed');
    expect(await db.outboxEvent.count()).toBe(0);

    await db.$transaction((tx) => outbox.record(tx, event('commit:1')));
    expect(await db.outboxEvent.count()).toBe(1);

    await expect(
      db.$transaction(async (tx) => {
        await tx.customer.count(); // stands for the business change in the same transaction
        await outbox.record(tx, event('commit:1'));
      }),
    ).rejects.toThrow();
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it('[BE-OBX-101] {OutboxService.record} (happy-path) a committed event is stored PENDING with its payload and idempotency key', async () => {
    const outbox = (await outboxContext()).get(m.OutboxService);
    const id = await db.$transaction((tx) =>
      outbox.record(tx, event('commit:2')),
    );
    const row = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      consumer_id: consumerId,
      event_type: 'sale.created',
      aggregate_type: 'sale',
      status: 'PENDING',
      attempts: 0,
      idempotency_key: 'commit:2',
      published_at: null,
    });
    expect(row.payload).toMatchObject({ branch_id: 1 });
  });

  it('[BE-OBX-102] {OutboxRelayService.runOnce} (happy-path) two relays at once publish every event exactly once (FOR UPDATE SKIP LOCKED)', async () => {
    const ctx = await outboxContext();
    const queues = ctx.get(m.QueueService);
    const config = ctx.get(m.ConfigService);
    const calls: string[] = [];
    // Slow publisher: both relays are inside a batch at the same time
    class Recording extends m.OutboxPublisher {
      private readonly real = new m.QueueOutboxPublisher(queues);
      canPublish(type: string) {
        return this.real.canPublish(type);
      }
      async publish(row: OutboxRow) {
        calls.push(row.idempotency_key);
        await new Promise((resolve) => setTimeout(resolve, 40));
        await this.real.publish(row);
      }
    }
    const relayA = new m.OutboxRelayService(
      db as never,
      new Recording(),
      config,
    );
    const relayB = new m.OutboxRelayService(
      db as never,
      new Recording(),
      config,
    );
    const keys = await insertEvents(35);

    let claimed = 0;
    let rounds = 0;
    while (await db.outboxEvent.count({ where: { status: 'PENDING' } })) {
      const results = await Promise.all([relayA.runOnce(), relayB.runOnce()]);
      claimed += results.reduce((sum, result) => sum + result.claimed, 0);
      // In the first round both relays hold a different full batch at the same time: neither waited for the other
      if (rounds++ === 0) {
        expect(results.map((r) => r.claimed)).toEqual([10, 10]);
      }
    }

    expect(claimed).toBe(35);
    expect([...calls].sort()).toEqual([...keys].sort());
    expect(new Set(calls).size).toBe(35);
    expect(
      await db.outboxEvent.count({
        where: { status: 'PUBLISHED', attempts: 1 },
      }),
    ).toBe(35);
    const queue = queueOf('automation.evaluate');
    try {
      expect(await queue.getJobCountByTypes('waiting')).toBe(35);
    } finally {
      await queue.close();
    }
  });

  it('[BE-OBX-103] {OutboxRelayService.runOnce} (happy-path) a batch killed after publishing and before committing is published again without a duplicate job', async () => {
    const ctx = await outboxContext();
    const [key] = await insertEvents(1);
    const row = await db.outboxEvent.findUniqueOrThrow({
      where: { idempotency_key: key },
    });
    // What a relay did before it died: the job was added, the transaction never committed
    await new m.QueueOutboxPublisher(ctx.get(m.QueueService)).publish({
      ...row,
      payload: row.payload as Record<string, unknown>,
    });
    expect(
      await db.outboxEvent.findUniqueOrThrow({
        where: { idempotency_key: key },
      }),
    ).toMatchObject({ status: 'PENDING' });

    expect(await ctx.get(m.OutboxRelayService).runOnce()).toMatchObject({
      claimed: 1,
      published: 1,
    });

    const queue = queueOf('automation.evaluate');
    try {
      expect(await queue.getJobCountByTypes('waiting')).toBe(1);
    } finally {
      await queue.close();
    }
  });

  it('[BE-OBX-104] {OutboxRelayService.runOnce} (failure) a failed publish stays pending and retries with exponential backoff', async () => {
    const ctx = await outboxContext();
    const config = ctx.get(m.ConfigService);
    let failing = true;
    const publisher = new (class extends m.OutboxPublisher {
      canPublish() {
        return true;
      }
      async publish() {
        if (failing) throw new Error('redis is down');
      }
    })();
    const relay = new m.OutboxRelayService(db as never, publisher, config);
    const [key] = await insertEvents(1);
    const t0 = new Date();

    expect(await relay.runOnce(t0)).toMatchObject({
      claimed: 1,
      retried: 1,
      published: 0,
    });
    let row = await db.outboxEvent.findUniqueOrThrow({
      where: { idempotency_key: key },
    });
    expect(row).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      last_error: 'redis is down',
    });
    expect(row.available_at.getTime()).toBe(t0.getTime() + 1000);

    // Not due yet: nothing is claimed
    expect(await relay.runOnce(new Date(t0.getTime() + 999))).toMatchObject({
      claimed: 0,
    });

    const t1 = new Date(t0.getTime() + 1000);
    expect(await relay.runOnce(t1)).toMatchObject({ claimed: 1, retried: 1 });
    row = await db.outboxEvent.findUniqueOrThrow({
      where: { idempotency_key: key },
    });
    expect(row.attempts).toBe(2);
    expect(row.available_at.getTime()).toBe(t1.getTime() + 2000);

    failing = false;
    const t2 = new Date(t1.getTime() + 2000);
    expect(await relay.runOnce(t2)).toMatchObject({ claimed: 1, published: 1 });
    row = await db.outboxEvent.findUniqueOrThrow({
      where: { idempotency_key: key },
    });
    expect(row).toMatchObject({
      status: 'PUBLISHED',
      attempts: 3,
      last_error: null,
    });
    expect(row.published_at?.getTime()).toBe(t2.getTime());
  });

  it('[BE-OBX-105] {OutboxRelayService.runOnce} (failure) an event type with no queue is parked as FAILED, not retried forever', async () => {
    const ctx = await outboxContext();
    await db.outboxEvent.create({
      data: {
        consumer_id: consumerId,
        event_type: 'sale.teleported',
        aggregate_type: 'sale',
        aggregate_id: '1',
        payload: {},
        idempotency_key: 'unmapped:1',
      },
    });
    expect(await ctx.get(m.OutboxRelayService).runOnce()).toMatchObject({
      claimed: 1,
      parked: 1,
      published: 0,
    });
    expect(
      await db.outboxEvent.findUniqueOrThrow({
        where: { idempotency_key: 'unmapped:1' },
      }),
    ).toMatchObject({
      status: 'FAILED',
      last_error: 'No queue is mapped to this event type.',
    });
    expect(await ctx.get(m.OutboxRelayService).runOnce()).toMatchObject({
      claimed: 0,
    });
  });

  it('[BE-OBX-106] {OutboxRetentionService.purgePublished} (happy-path) removes only published events older than 7 days, in chunks', async () => {
    const ctx = await outboxContext();
    const now = new Date('2026-11-30T00:00:00.000Z');
    const row = (
      key: string,
      status: string,
      publishedDaysAgo: number | null,
    ) => ({
      key,
      status,
      published_at:
        publishedDaysAgo === null
          ? null
          : new Date(now.getTime() - publishedDaysAgo * DAY),
    });
    const rows = [
      row('old-published', 'PUBLISHED', 8),
      row('edge-published', 'PUBLISHED', 7.01),
      row('recent-published', 'PUBLISHED', 6.9),
      row('old-pending', 'PENDING', null),
      row('old-failed', 'FAILED', null),
    ];
    for (const r of rows) {
      await db.$executeRaw`INSERT INTO outbox_events (consumer_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key, status, published_at, created_at)
        VALUES (${consumerId}, 'sale.created', 'sale', '1', '{}'::jsonb, ${r.key}, ${r.status}::"OutboxStatus", ${r.published_at}, ${new Date(now.getTime() - 30 * DAY)})`;
    }
    // More than one chunk of 5000 old rows
    await db.$executeRaw`INSERT INTO outbox_events (consumer_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key, status, published_at)
      SELECT ${consumerId}, 'sale.created', 'sale', g::text, '{}'::jsonb, 'bulk:' || g, 'PUBLISHED'::"OutboxStatus", ${new Date(now.getTime() - 9 * DAY)}
      FROM generate_series(1, 5200) g`;

    expect(await ctx.get(m.OutboxRetentionService).purgePublished(now)).toBe(
      5202,
    );
    const left = await db.outboxEvent.findMany({
      orderBy: { idempotency_key: 'asc' },
      select: { idempotency_key: true },
    });
    expect(left.map((r) => r.idempotency_key)).toEqual([
      'old-failed',
      'old-pending',
      'recent-published',
    ]);
    expect(await ctx.get(m.OutboxRetentionService).purgePublished(now)).toBe(0);
  });

  it('[BE-OBX-108] {OutboxRelayService.start} {OutboxRelayService.stop} the polling loop publishes events that arrive later and stops cleanly', async () => {
    const relay = (await outboxContext()).get(m.OutboxRelayService);
    relay.start();
    relay.start(); // a second start does not run a second loop
    try {
      const [key] = await insertEvents(1);
      await until(
        async () =>
          (
            await db.outboxEvent.findUniqueOrThrow({
              where: { idempotency_key: key },
            })
          ).status === 'PUBLISHED',
        'the polling relay to publish',
      );
    } finally {
      await relay.stop();
    }
    const [late] = await insertEvents(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(
      (
        await db.outboxEvent.findUniqueOrThrow({
          where: { idempotency_key: late },
        })
      ).status,
    ).toBe('PENDING');
    await expect(relay.stop()).resolves.toBeUndefined();
  });

  it('[BE-QUE-100] {QueueService.enqueue} (happy-path) one job per idempotency key, whatever characters the key holds', async () => {
    const queues = (await outboxContext()).get(m.QueueService);
    for (const key of [
      'invoice:42:sms',
      '12345',
      'automation:7:99:2026-11-30',
      'a%3Ab',
    ]) {
      const first = await queues.enqueue(
        'sms.transactional',
        'send',
        { n: 1 },
        { idempotencyKey: key },
      );
      const second = await queues.enqueue(
        'sms.transactional',
        'send',
        { n: 2 },
        { idempotencyKey: key },
      );
      expect(first).toEqual({ jobId: m.jobIdFromKey(key), duplicate: false });
      expect(second.duplicate).toBe(true);
    }
    const counts = await queues.counts();
    expect(counts['sms.transactional'].waiting).toBe(4);
    const job = await queues
      .getQueue('sms.transactional')
      .getJob(m.jobIdFromKey('12345'));
    expect(job?.data).toEqual({ n: 1 });
    expect(job?.opts.attempts).toBe(5);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
  });

  async function workerContext(processors?: Record<string, unknown>) {
    let builder = Test.createTestingModule({ imports: [m.WorkerModule] });
    if (processors) {
      builder = builder
        .overrideProvider(m.WORKER_PROCESSORS)
        .useValue(processors);
    }
    const moduleRef = await builder.compile();
    await moduleRef.init();
    opened.push(moduleRef);
    return moduleRef;
  }

  it('[BE-WRK-100] {WorkerRuntimeService.drain} (happy-path) an outbox event travels Postgres, relay, queue and no-op processor; the worker schedules retention in Asia/Dhaka and shows a heartbeat', async () => {
    const ctx = await workerContext();
    const [key] = await insertEvents(1);
    await until(
      async () =>
        (
          await db.outboxEvent.findUniqueOrThrow({
            where: { idempotency_key: key },
          })
        ).status === 'PUBLISHED',
      'the relay to publish',
    );
    const queue = queueOf('automation.evaluate');
    try {
      const job = await until(async () => {
        const found = await queue.getJob(m.jobIdFromKey(key));
        return found && (await found.isCompleted()) ? found : undefined;
      }, 'the no-op processor to consume the job');
      // Since Step 4 the worker's SMS provider (the mock here) gives `automation.evaluate` the invoice handler, which finds no
      // sale 1 for this shop and does nothing; the event still travelled Postgres, relay, queue and processor
      expect(job.returnvalue).toEqual({
        skipped: 'sale_missing',
        sms: null,
        email: null,
        link: null,
      });
      expect(job.data).toMatchObject({
        event_type: 'sale.created',
        consumer_id: consumerId,
      });
    } finally {
      await queue.close();
    }

    const maintenance = queueOf('system.maintenance');
    try {
      const schedulers = await maintenance.getJobSchedulers();
      expect(schedulers).toHaveLength(10);
      // Open online payments are looked at every minute; the recheck schedule starts at 2 minutes (D-102)
      expect(
        schedulers.find((x) => x.key === 'payments-reconcile'),
      ).toMatchObject({
        name: 'payments.reconcile',
        pattern: '* * * * *',
        tz: 'Asia/Dhaka',
      });
      // Custom domains are looked at every minute (D-097)
      expect(
        schedulers.find((x) => x.key === 'store-domains-poll'),
      ).toMatchObject({ name: 'store.domains-poll', every: 60_000 });
      expect(
        schedulers.find((s) => s.key === m.OUTBOX_RETENTION_SCHEDULE.id),
      ).toMatchObject({ pattern: '30 3 * * *', tz: 'Asia/Dhaka' });
      // Step 3a: free monthly SMS credit, at 00:10 Dhaka time on the 1st
      expect(
        schedulers.find((s) => s.key === m.SMS_FREE_CREDIT_SCHEDULE.id),
      ).toMatchObject({
        name: 'sms.monthly-free-credit',
        pattern: '10 0 1 * *',
        tz: 'Asia/Dhaka',
      });
      // Step 5b: web-order stock holds are checked every 10 minutes
      expect(
        schedulers.find((x) => x.key === 'online-hold-expiry'),
      ).toMatchObject({
        name: 'online.release-expired-holds',
        pattern: '*/10 * * * *',
        tz: 'Asia/Dhaka',
      });
      // Step 7: campaigns and automations are looked at every minute
      expect(schedulers.find((x) => x.key === 'campaigns-tick')).toMatchObject({
        name: 'campaigns.tick',
        every: 60_000,
      });
      // Step 3b: master-balance monitor hourly, daily roll-up hourly, ledger check 02:30, log retention 03:45 (Dhaka)
      for (const [id, name, pattern] of [
        ['sms-master-monitor', 'sms.master-monitor', '5 * * * *'],
        ['sms-daily-stats', 'sms.daily-stats', '20 * * * *'],
        ['sms-verify-ledger', 'sms.verify-ledger', '30 2 * * *'],
        ['sms-log-retention', 'sms.log-retention', '45 3 * * *'],
      ]) {
        expect(schedulers.find((s) => s.key === id)).toMatchObject({
          name,
          pattern,
          tz: 'Asia/Dhaka',
        });
      }
    } finally {
      await maintenance.close();
    }

    // Step 3b: the delivery-report poll runs every minute on its own queue
    const dlr = queueOf('dlr.poll');
    try {
      const schedulers = await dlr.getJobSchedulers();
      expect(schedulers).toHaveLength(1);
      expect(schedulers[0]).toMatchObject({
        key: m.DLR_POLL_SCHEDULE.id,
        name: 'dlr.poll',
        every: 60_000,
      });
    } finally {
      await dlr.close();
    }

    const health = await ctx.get(m.QueueHealthService).check();
    expect(health).toEqual({ status: 'healthy', workers: 1 });
    expect((await probe.keys(`${prefix}:worker:heartbeat:*`)).length).toBe(1);
  });

  it('[BE-WRK-101] {WorkerRuntimeService.drain} (happy-path) SIGTERM-style shutdown finishes the running job, stops the relay and removes the heartbeat', async () => {
    let started = false;
    let finished = false;
    const slow = async () => {
      started = true;
      await new Promise((resolve) => setTimeout(resolve, 700));
      finished = true;
      return 'done';
    };
    const ctx = await workerContext({ 'sms.transactional': slow });
    const runtime = ctx.get(m.WorkerRuntimeService);
    await ctx
      .get(m.QueueService)
      .enqueue('sms.transactional', 'send', {}, { idempotencyKey: 'drain:1' });
    await until(async () => started, 'the slow job to start');

    await runtime.drain();
    expect(finished).toBe(true);
    const counts = await ctx
      .get(m.QueueService)
      .getQueue('sms.transactional')
      .getJobCounts('active', 'completed', 'waiting');
    expect(counts).toMatchObject({ active: 0, completed: 1, waiting: 0 });
    expect(await probe.keys(`${prefix}:worker:heartbeat:*`)).toEqual([]);

    // Relay is stopped: a new event stays pending
    const [key] = await insertEvents(1);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      (
        await db.outboxEvent.findUniqueOrThrow({
          where: { idempotency_key: key },
        })
      ).status,
    ).toBe('PENDING');
    await expect(runtime.drain()).resolves.toBeUndefined();
  });

  it('[BE-WRK-102] {WorkerRuntimeService.drain} (failure) a job that fails for good is copied to system.dead-letter and stays in the failed set', async () => {
    const boom = async () => {
      throw new UnrecoverableError('provider rejected the number');
    };
    const ctx = await workerContext({ 'sms.transactional': boom });
    const queues = ctx.get(m.QueueService);
    const { jobId } = await queues.enqueue(
      'sms.transactional',
      'send',
      { to: '017' },
      { idempotencyKey: 'dead:1' },
    );

    const record = await until(
      () =>
        queues
          .getQueue('system.dead-letter')
          .getJob(m.jobIdFromKey(m.deadLetterKey('sms.transactional', jobId))),
      'the dead-letter record',
    );
    expect(record.data).toMatchObject({
      queue: 'sms.transactional',
      job_id: jobId,
      failed_reason: 'provider rejected the number',
      data: { to: '017' },
    });
    expect((await queues.counts())['sms.transactional'].failed).toBe(1);
  });

  it('[BE-WRK-103] a worker started with REDIS_ENABLED=false refuses to run and says why', async () => {
    const ctx = await workerContext();
    const config = ctx.get(m.ConfigService);
    const off = new m.WorkerRuntimeService(
      Object.create(config, { redisEnabled: { value: false } }),
      ctx.get(m.QueueService),
      ctx.get(m.OutboxRelayService),
      {},
    );
    await expect(off.onApplicationBootstrap()).rejects.toThrow(
      'The worker needs Redis. Set REDIS_ENABLED=true',
    );
  });

  it('[BE-WRK-104] {QueueHealthService.check} (happy-path) the API with REDIS_ENABLED=true reports a healthy queue and one worker, and nothing else', async () => {
    await workerContext();
    const { createTestApp } = await import('../helpers/app');
    const { api } = await import('../helpers/http');
    const { app } = await createTestApp();
    try {
      const response = await api(app).anonymous().get('/health');
      expect(response.body.services.queue).toEqual({
        status: 'healthy',
        workers: 1,
      });
      expect(JSON.stringify(response.body.services.queue)).not.toContain(
        String(redis.port),
      );
    } finally {
      await app.close();
    }
  });

  it('[BE-WRK-105] the retention processor of the worker deletes old published events', async () => {
    const ctx = await workerContext();
    await db.$executeRaw`INSERT INTO outbox_events (consumer_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key, status, published_at)
      VALUES (${consumerId}, 'sale.created', 'sale', '1', '{}'::jsonb, 'old-pub', 'PUBLISHED'::"OutboxStatus", ${new Date(Date.now() - 9 * DAY)})`;
    await ctx
      .get(m.QueueService)
      .getQueue('system.maintenance')
      .add('outbox.retention', {});
    await until(
      async () =>
        (await db.outboxEvent.count({
          where: { idempotency_key: 'old-pub' },
        })) === 0,
      'retention to delete the old event',
    );
  });

  // Keeps the Prisma namespace import used for typing helpers above
  it('[BE-OBX-107] the outbox table has the relay-scan and consumer indexes', async () => {
    const rows = await db.$queryRaw<{ indexname: string; indexdef: string }[]>(
      Prisma.sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'outbox_events'`,
    );
    const defs = rows.map((r) => r.indexdef).join('\n');
    expect(defs).toContain('(status, available_at)');
    expect(defs).toContain('(consumer_id)');
    expect(defs).toMatch(/UNIQUE INDEX .*\(idempotency_key\)/);
  });
});
