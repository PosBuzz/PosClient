import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { createCustomer, seedSmsPrices } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma } from '../helpers/db';
import { newWorld, World } from '../helpers/domain';
import { findViolations } from '../helpers/invariants';
import {
  TestRedis,
  jobSnapshot,
  queueSnapshot,
  startTestRedis,
  until,
} from '../helpers/redis';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';

// The whole path of a digital invoice (PLAN 24) with a real Postgres and a real Redis: SalesService.create writes
// `sale.created` -> the worker's relay publishes it -> the invoice processor -> SmsService -> sms.transactional -> the worker
// sends through the mock MiMSMS. The API process has Redis on here (the e2e stack keeps it off and uses the worker alone).
describe('digital invoice through the outbox, the queues and the worker (real Postgres + Redis)', () => {
  const db = getPrisma();
  const provider = new InMemorySmsProvider();
  const prefix = `test_${randomUUID().slice(0, 8)}`;
  let redis: TestRedis;
  let probe: IORedis;
  let api: Awaited<ReturnType<typeof createTestApp>>;
  let worker: TestingModule;
  let w: World;
  type Mods = {
    SmsCreditService: typeof import('../../src/sms/sms-credit.service').SmsCreditService;
    SalesService: typeof import('../../src/consumer/sales/services/sales.service').SalesService;
    InvoiceDispatchService: typeof import('../../src/invoice/invoice-dispatch.service').InvoiceDispatchService;
  };
  let m: Mods;

  beforeAll(async () => {
    redis = await startTestRedis();
    Object.assign(process.env, {
      REDIS_ENABLED: 'true',
      REDIS_HOST: redis.host,
      REDIS_PORT: String(redis.port),
      REDIS_PREFIX: prefix,
      WORKER_SHUTDOWN_TIMEOUT_MS: '5000',
      OUTBOX_RELAY_POLL_MS: '50',
    });
    m = {
      ...(await import('../../src/sms/sms-credit.service')),
      ...(await import('../../src/consumer/sales/services/sales.service')),
      ...(await import('../../src/invoice/invoice-dispatch.service')),
    };
    const { WorkerModule } = await import('../../src/worker/worker.module');
    probe = new IORedis({ host: redis.host, port: redis.port });
    api = await createTestApp({ overrides: [[SMS_PROVIDER, provider]] });
    worker = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(SMS_PROVIDER)
      .useValue(provider)
      .compile();
    await worker.init();
  });
  afterAll(async () => {
    await worker?.close();
    await api?.app.close();
    const keys = await probe?.keys(`${prefix}*`);
    if (keys?.length) await probe.del(...keys);
    probe?.disconnect();
    await redis?.stop();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, {
      app: api.app,
      get: (token) => api.app.get(token, { strict: false }),
    });
    provider.reset();
    await seedSmsPrices(db);
    for (const feature of ['messaging.sms', 'messaging.email']) {
      await db.planFeature.create({
        data: { plan_id: w.tenant.plan.id, feature_key: feature },
      });
    }
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  const sell = async () => {
    const customer = await createCustomer(db, {
      consumer_id: w.tenant.consumer.id,
      phone: '01712345678',
    });
    const variant = await w.stock({
      price: 100,
      batches: [{ qty: 10, cost: 40 }],
    });
    return w.sell([{ variant, qty: 1 }], { customer_id: customer.id });
  };

  /**
   * Where a sale's invoice stopped, for a timeout in this file: the outbox event, the SMS row, the invoice link, what the mock
   * provider was asked to send, and the jobs in each queue. Only read when a wait times out; rows are cut down to the fields
   * that say how far the work got (state, attempts, error, times).
   */
  const stoppedAt =
    (saleId: number, key: string, started: number) => async () => {
      const event = await db.outboxEvent.findUnique({
        where: { idempotency_key: `sale.created:${saleId}` },
      });
      const sms = await db.smsMessage.findUnique({
        where: { idempotency_key: key },
      });
      const link = await db.invoiceLink.findUnique({
        where: { sale_id: saleId },
      });
      return {
        seconds_since_the_sale: (Date.now() - started) / 1000,
        outbox_event: event && {
          status: event.status,
          attempts: event.attempts,
          last_error: event.last_error,
          created_at: event.created_at,
          available_at: event.available_at,
          published_at: event.published_at,
        },
        sms_message: sms && {
          status: sms.status,
          attempts: sms.attempts,
          error: sms.error,
          charged_poisha: sms.charged_poisha,
          created_at: sms.created_at,
          sent_at: sms.sent_at,
        },
        invoice_link_created: link !== null,
        provider_calls: provider.sent.length,
        queues: await queueSnapshot(probe, prefix),
        jobs: await jobSnapshot(probe, prefix),
        outbox_events: (
          await db.outboxEvent.findMany({ orderBy: { id: 'asc' } })
        ).map((e) => ({
          id: e.id,
          consumer_id: e.consumer_id,
          event_type: e.event_type,
          status: e.status,
          key: e.idempotency_key,
        })),
        sms_credit: await db.creditBalance.findMany({
          where: { channel: 'SMS' },
          select: { consumer_id: true, balance_poisha: true },
        }),
        feature_rows: (await db.planFeature.findMany()).map(
          (f) => `${f.plan_id}:${f.feature_key}`,
        ),
        this_shop: w.tenant.consumer.id,
        sale_created_at: (
          await db.sale.findUnique({
            where: { id: saleId },
            select: { created_at: true },
          })
        )?.created_at,
        credit_ledger: (
          await db.creditLedger.findMany({ orderBy: { id: 'asc' } })
        ).map((l) => ({
          consumer_id: l.consumer_id,
          kind: l.kind,
          delta_poisha: l.delta_poisha,
          created_at: l.created_at,
        })),
        // The decision again, now that everything is settled: sent means the first decision ran before the credit was
        // visible to it; skipped again means the state or the settings are what they are
        decided_again: await api.moduleRef
          .get(m.InvoiceDispatchService, { strict: false })
          .onSaleCreated(w.tenant.consumer.id, saleId)
          .catch((error: Error) => `threw: ${error.message}`),
      };
    };

  it('[BE-INV-130] a sale with a phone gets its invoice SMS within seconds, exactly once, charged once', async () => {
    const credit = api.moduleRef.get(m.SmsCreditService, { strict: false });
    await credit.credit({
      consumerId: w.tenant.consumer.id,
      amountPoisha: 1000,
      kind: 'TOPUP',
      reference: 'x',
    });
    const started = Date.now();
    const sale = await sell();
    const key = `invoice:${sale.id}:sms`;
    await until(
      async () =>
        (await db.smsMessage.findUnique({ where: { idempotency_key: key } }))
          ?.status === 'SENT',
      'the invoice SMS to be sent',
      15_000,
      stoppedAt(sale.id, key, started),
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(provider.sent).toHaveLength(1);
    const link = await db.invoiceLink.findUniqueOrThrow({
      where: { sale_id: sale.id },
    });
    expect(provider.sent[0].message).toContain(`/i/${link.token}`);
    expect(provider.sent[0].to).toBe('8801712345678');
    const row = await db.smsMessage.findUniqueOrThrow({
      where: { idempotency_key: key },
    });
    expect(row.transaction_type).toBe('T');
    expect(row.charged_poisha).toBeGreaterThan(0);
    // the outbox row was published, and replaying the event neither sends nor charges again
    const event = await db.outboxEvent.findUniqueOrThrow({
      where: { idempotency_key: `sale.created:${sale.id}` },
    });
    expect(event.status).toBe('PUBLISHED');
    const before = await credit.balance(w.tenant.consumer.id);
    await db.outboxEvent.create({
      data: {
        consumer_id: w.tenant.consumer.id,
        event_type: 'sale.created',
        aggregate_type: 'sale',
        aggregate_id: String(sale.id),
        payload: event.payload as object,
        idempotency_key: `sale.created:${sale.id}:replay`,
      },
    });
    await until(
      async () =>
        (
          await db.outboxEvent.findUniqueOrThrow({
            where: { idempotency_key: `sale.created:${sale.id}:replay` },
          })
        ).status === 'PUBLISHED',
      'the replay to be published',
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(provider.sent).toHaveLength(1);
    expect(await credit.balance(w.tenant.consumer.id)).toEqual(before);
  });

  it('[BE-INV-131] with no credit the default rule sends nothing and charges nothing', async () => {
    const sale = await sell();
    await until(
      async () =>
        (
          await db.outboxEvent.findUniqueOrThrow({
            where: { idempotency_key: `sale.created:${sale.id}` },
          })
        ).status === 'PUBLISHED',
      'the event to be published',
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(provider.sent).toHaveLength(0);
    expect(
      await db.smsMessage.count({
        where: { consumer_id: w.tenant.consumer.id },
      }),
    ).toBe(0);
  });
});
