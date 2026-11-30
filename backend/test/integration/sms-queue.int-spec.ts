import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { createTenant, seedSmsPrices } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { TestRedis, startTestRedis, until } from '../helpers/redis';
import { findViolations } from '../helpers/invariants';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER, SmsSendError } from '../../src/sms/sms.types';

// The whole path of an SMS with a real Postgres and a real Redis: SmsService.send -> sms.transactional queue -> worker
// processor -> mock MiMSMS -> credit confirmed. Modules that read REDIS_ENABLED when they load are imported after the
// environment is set.
describe('SMS through the queue and the worker (real Postgres + Redis)', () => {
  const db = getPrisma();
  const provider = new InMemorySmsProvider();
  const prefix = `test_${randomUUID().slice(0, 8)}`;
  let redis: TestRedis;
  let probe: IORedis;
  let api: Awaited<ReturnType<typeof createTestApp>>;
  let worker: TestingModule;
  let consumerId: number;
  type Mods = {
    SmsService: typeof import('../../src/sms/sms.service').SmsService;
    SmsCreditService: typeof import('../../src/sms/sms-credit.service').SmsCreditService;
    QueueService: typeof import('../../src/queue/queue.service').QueueService;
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
      ...(await import('../../src/sms/sms.service')),
      ...(await import('../../src/sms/sms-credit.service')),
      ...(await import('../../src/queue/queue.service')),
    };
    const { WorkerModule } = await import('../../src/worker/worker.module');
    probe = new IORedis({ host: redis.host, port: redis.port });
    await resetDb();
    await seedSmsPrices(db);
    consumerId = (await createTenant(db)).consumer.id;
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
  beforeEach(() => provider.reset());
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  const send = (idempotencyKey: string, type: 'T' | 'P' = 'T') =>
    api.moduleRef.get(m.SmsService, { strict: false }).send({
      consumerId,
      to: '01712345678',
      body: 'Your order has shipped',
      type,
      idempotencyKey,
    });
  const status = async (id: string) =>
    (await db.smsMessage.findUniqueOrThrow({ where: { id: BigInt(id) } }))
      .status;

  it('[BE-SMS-190] {SmsService.send} (happy-path) a transactional SMS is queued, sent by the worker with the real sms_Count, and charged once', async () => {
    const credit = api.moduleRef.get(m.SmsCreditService, { strict: false });
    await credit.credit({
      consumerId,
      amountPoisha: 1000,
      kind: 'TOPUP',
      reference: 'bank-1',
    });
    const outcome = await send('invoice:1:sms');
    expect(outcome).toMatchObject({ status: 'accepted' });
    const id = (outcome as { messageId: string }).messageId;
    await until(
      async () => (await status(id)) === 'SENT',
      'the worker to send',
    );
    expect(provider.sent).toHaveLength(1);
    expect(await credit.balance(consumerId)).toMatchObject({
      balancePoisha: 954,
      reservedPoisha: 0,
    });
    // the same business event again (an outbox replay, a double click) neither sends nor charges
    expect(await send('invoice:1:sms')).toMatchObject({ status: 'duplicate' });
    expect(provider.sent).toHaveLength(1);
  });

  it('[BE-SMS-191] {SmsService.processMessage} a global promotional pause holds a queued promotional job with its credit still reserved, and the job is sent once the pause is lifted', async () => {
    const credit = api.moduleRef.get(m.SmsCreditService, { strict: false });
    const queues = api.moduleRef.get(m.QueueService, { strict: false });
    await credit.credit({ consumerId, amountPoisha: 1000, kind: 'ADJUSTMENT' });
    const row = await db.smsMessage.create({
      data: {
        consumer_id: consumerId,
        idempotency_key: 'campaign:5:1',
        route: 'NONMASKED_PROMOTIONAL',
        transaction_type: 'P',
        sender_id: 'PosBuzz',
        to_number: '8801712345678',
        body: 'Eid offer',
        encoding: 'GSM-7',
        segments_estimated: 1,
        unit_price_poisha: 31,
        reserved_poisha: 31,
      },
    });
    await db.$transaction((tx) =>
      credit.reserve(tx, {
        consumerId,
        messageId: row.id,
        amountPoisha: 31,
      }),
    );
    await db.smsPlatformControl.update({
      where: { id: 1 },
      data: { promotional_paused: true },
    });
    await queues.enqueue(
      'sms.promotional',
      'send',
      { message_id: String(row.id) },
      { idempotencyKey: 'campaign:5:1' },
    );
    const queue = queues.getQueue('sms.promotional');
    const jobId = (await queue.getJobs(['delayed', 'waiting', 'active']))[0]
      ?.id;
    await until(
      async () =>
        (await queue.getJob(jobId as string))
          ?.getState()
          .then((state) => state === 'delayed'),
      'the paused job to be held back',
    );
    expect(await status(String(row.id))).toBe('QUEUED');
    expect(provider.sent).toHaveLength(0);
    expect(await credit.balance(consumerId)).toMatchObject({
      reservedPoisha: 31,
    });
    await db.smsPlatformControl.update({
      where: { id: 1 },
      data: { promotional_paused: false },
    });
    await (await queue.getJob(jobId as string))?.promote();
    await until(
      async () => (await status(String(row.id))) === 'SENT',
      'the held job to be sent after the pause',
    );
    expect(await credit.balance(consumerId)).toMatchObject({
      reservedPoisha: 0,
    });
  });

  it('[BE-SMS-192] {SmsService.processMessage} (failure) a timeout is not retried by the queue, and a refused connection is retried until it works', async () => {
    const credit = api.moduleRef.get(m.SmsCreditService, { strict: false });
    await credit.credit({ consumerId, amountPoisha: 5000, kind: 'ADJUSTMENT' });
    provider.unknownAfterSend = true;
    const unknown = await send('invoice:3:sms');
    const unknownId = (unknown as { messageId: string }).messageId;
    await until(
      async () => (await status(unknownId)) === 'UNKNOWN',
      'the message to be marked unknown',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(provider.sent).toHaveLength(1);
    provider.unknownAfterSend = false;
    provider.failNext = new SmsSendError('refused', 'transient');
    const retried = await send('invoice:4:sms');
    const retriedId = (retried as { messageId: string }).messageId;
    await until(
      async () => (await status(retriedId)) === 'SENT',
      'the retry (5 s backoff) to succeed',
      20_000,
    );
    expect(provider.sent).toHaveLength(2);
  });
});
