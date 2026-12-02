import { PAYMENT_RECONCILE_SCHEDULE } from './worker-runtime.service';
import { DelayedError, UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { EmailSendError } from '../email/email.types';
import { QUEUE_NAMES } from '../queue/queue-registry';
import { SMS_PAUSE_RECHECK_MS } from '../sms/sms.service';
import { SmsSendError } from '../sms/sms.types';
import { heartbeatKey, heartbeatPattern } from './heartbeat';
import {
  CAMPAIGN_TICK_JOB,
  DLR_POLL_JOB,
  DOMAIN_POLL_JOB,
  ONLINE_HOLD_EXPIRY_JOB,
  OUTBOX_RETENTION_JOB,
  PAYMENT_RECONCILE_JOB,
  SMS_DAILY_STATS_JOB,
  SMS_FREE_CREDIT_JOB,
  SMS_LOG_RETENTION_JOB,
  SMS_MASTER_MONITOR_JOB,
  SMS_VERIFY_LEDGER_JOB,
  buildProcessors,
  noopProcessor,
} from './processors';

const job = (name: string, queueName = 'sms.transactional') =>
  ({ id: '5', name, queueName }) as unknown as Job;

describe('worker processors', () => {
  const retention = { purgePublished: jest.fn().mockResolvedValue(3) };
  beforeEach(() => retention.purgePublished.mockClear());

  it('[BE-WRK-001] without WORKER_NOOP_PROCESSORS only the maintenance queue has a processor', () => {
    expect(Object.keys(buildProcessors({ noop: false, retention }))).toEqual([
      'system.maintenance',
    ]);
  });

  it('[BE-WRK-002] with WORKER_NOOP_PROCESSORS every business queue gets the do-nothing processor', () => {
    const processors = buildProcessors({ noop: true, retention });
    for (const queue of QUEUE_NAMES) {
      expect(processors[queue]).toBe(noopProcessor);
    }
    expect(processors['system.dead-letter']).toBeUndefined();
  });

  it('[BE-WRK-003] the no-op processor returns a receipt and touches nothing', async () => {
    await expect(noopProcessor(job('x', 'dlr.poll'), 'token')).resolves.toEqual(
      { noop: true, queue: 'dlr.poll', job_id: '5' },
    );
    await expect(
      noopProcessor({ name: 'x', queueName: 'q' } as unknown as Job, 't'),
    ).resolves.toMatchObject({ job_id: null });
  });

  it('[BE-WRK-004] the retention job deletes published events and reports how many', async () => {
    const processors = buildProcessors({ noop: false, retention });
    await expect(
      processors['system.maintenance']?.(
        job(OUTBOX_RETENTION_JOB, 'system.maintenance'),
        't',
      ),
    ).resolves.toEqual({ deleted: 3 });
    expect(retention.purgePublished).toHaveBeenCalledTimes(1);
  });

  it('[BE-WRK-005] an unknown maintenance job fails for good instead of retrying', async () => {
    const processors = buildProcessors({ noop: false, retention });
    await expect(
      processors['system.maintenance']?.(
        job('mystery', 'system.maintenance'),
        't',
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(retention.purgePublished).not.toHaveBeenCalled();
  });

  it('[BE-WRK-007] the hold-expiry job releases the holds of Pending web orders, and is unknown to a worker without the stock service', async () => {
    const releaseExpiredHolds = jest
      .fn()
      .mockResolvedValue({ released: 2, failed: 0 });
    const withHolds = buildProcessors({
      noop: false,
      retention,
      onlineHolds: { releaseExpiredHolds },
    });
    await expect(
      withHolds['system.maintenance']?.(
        job(ONLINE_HOLD_EXPIRY_JOB, 'system.maintenance'),
        't',
      ),
    ).resolves.toEqual({ released: 2, failed: 0 });
    expect(releaseExpiredHolds).toHaveBeenCalledTimes(1);
    const without = buildProcessors({ noop: false, retention });
    await expect(
      without['system.maintenance']?.(
        job(ONLINE_HOLD_EXPIRY_JOB, 'system.maintenance'),
        't',
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('[BE-WRK-010] the payments job re-checks open online payments and clears old webhook logs, and without the payment service it is refused', async () => {
    const reconcile = jest
      .fn()
      .mockResolvedValue({ checked: 3, paid: 1, expired: 1, failed: 0 });
    const purgeOldWebhookLogs = jest.fn().mockResolvedValue({ deleted: 4 });
    const purgeOldChecks = jest.fn().mockResolvedValue({ deleted: 6 });
    const withPayments = buildProcessors({
      noop: false,
      retention,
      payments: { reconcile, purgeOldWebhookLogs, purgeOldChecks },
    });
    await expect(
      withPayments['system.maintenance']?.(
        job(PAYMENT_RECONCILE_JOB, 'system.maintenance'),
        't',
      ),
    ).resolves.toEqual({
      checked: 3,
      paid: 1,
      expired: 1,
      failed: 0,
      purged: 4,
      purged_checks: 6,
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(purgeOldWebhookLogs).toHaveBeenCalledTimes(1);
    expect(purgeOldChecks).toHaveBeenCalledTimes(1);
    const without = buildProcessors({ noop: false, retention });
    await expect(
      without['system.maintenance']?.(
        job(PAYMENT_RECONCILE_JOB, 'system.maintenance'),
        't',
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('[BE-WRK-011] the payments job also asks about refunds a gateway only started, and reports what it found', async () => {
    const reconcilePending = jest
      .fn()
      .mockResolvedValue({ checked: 2, done: 1, failed: 0 });
    const withRefunds = buildProcessors({
      noop: false,
      retention,
      payments: {
        reconcile: jest
          .fn()
          .mockResolvedValue({ checked: 0, paid: 0, expired: 0, failed: 0 }),
        purgeOldWebhookLogs: jest.fn().mockResolvedValue({ deleted: 0 }),
        purgeOldChecks: jest.fn().mockResolvedValue({ deleted: 0 }),
      },
      refunds: { reconcilePending },
    });
    await expect(
      withRefunds['system.maintenance']?.(
        job(PAYMENT_RECONCILE_JOB, 'system.maintenance'),
        't',
      ),
    ).resolves.toMatchObject({ refunds: { checked: 2, done: 1, failed: 0 } });
    expect(reconcilePending).toHaveBeenCalledTimes(1);
  });

  const eventJob = (event_type: string, payload: Record<string, unknown>) =>
    ({
      queueName: 'automation.evaluate',
      name: event_type,
      data: {
        consumer_id: 7,
        event_type,
        payload,
        outbox_id: '1',
        aggregate_type: 'sale',
        aggregate_id: '9',
        occurred_at: '2026-12-02T00:00:00.000Z',
      },
      attemptsMade: 0,
      opts: { attempts: 5 },
    }) as unknown as Job;

  it('[BE-WRK-012] order events go to the order-message handler: online_order.placed and payment.paid, and the automations still hear them', async () => {
    const onOrderPlaced = jest.fn().mockResolvedValue({ skipped: null });
    const onPaymentPaid = jest.fn().mockResolvedValue({ skipped: null });
    const onEvent = jest.fn().mockResolvedValue({ queued: 0 });
    const processors = buildProcessors({
      noop: false,
      retention,
      orderMessages: { onOrderPlaced, onPaymentPaid },
      automations: { onEvent, scanDueShops: jest.fn(), processDue: jest.fn() },
    });
    const run = processors['automation.evaluate']!;
    await run(eventJob('online_order.placed', { sale_id: 9 }), 't');
    expect(onOrderPlaced).toHaveBeenCalledWith(7, 9);
    await run(
      eventJob('payment.paid', { sale_id: 9, payment_id: 4, method: 'MFS' }),
      't',
    );
    expect(onPaymentPaid).toHaveBeenCalledWith(7, 9, 4);
    // the automations were offered both events as well
    expect(onEvent.mock.calls.map(([, type]) => type)).toEqual([
      'online_order.placed',
      'payment.paid',
    ]);
    // another event is not an order message
    await run(eventJob('sale.created', { sale_id: 9 }), 't');
    expect(onOrderPlaced).toHaveBeenCalledTimes(1);
    expect(onPaymentPaid).toHaveBeenCalledTimes(1);
  });

  it('[BE-WRK-013] a failed order message is thrown for the queue to retry, but only after the automations were offered the event', async () => {
    const onEvent = jest.fn().mockResolvedValue({ queued: 0 });
    const processors = buildProcessors({
      noop: false,
      retention,
      orderMessages: {
        onOrderPlaced: jest.fn().mockRejectedValue(new Error('provider down')),
        onPaymentPaid: jest.fn(),
      },
      automations: { onEvent, scanDueShops: jest.fn(), processDue: jest.fn() },
    });
    await expect(
      processors['automation.evaluate']!(
        eventJob('online_order.placed', { sale_id: 9 }),
        't',
      ),
    ).rejects.toThrow('provider down');
    expect(onEvent).toHaveBeenCalledTimes(1);
    // a worker without a provider has no order messages: the event finishes without doing anything
    const without = buildProcessors({
      noop: false,
      retention,
      automations: { onEvent, scanDueShops: jest.fn(), processDue: jest.fn() },
    });
    await expect(
      without['automation.evaluate']!(
        eventJob('payment.paid', { sale_id: 9, payment_id: 4 }),
        't',
      ),
    ).resolves.toEqual({ handled: false, event_type: 'payment.paid' });
  });

  it('[BE-WRK-016] a failed payment message is thrown for the queue to retry too, and a thrown non-Error is wrapped', async () => {
    const onEvent = jest.fn().mockResolvedValue({ queued: 0 });
    const build = (reason: unknown) =>
      buildProcessors({
        noop: false,
        retention,
        orderMessages: {
          onOrderPlaced: jest.fn().mockRejectedValue(reason),
          onPaymentPaid: jest.fn().mockRejectedValue(reason),
        },
        automations: {
          onEvent,
          scanDueShops: jest.fn(),
          processDue: jest.fn(),
        },
      })['automation.evaluate']!;
    await expect(
      build(new Error('mail down'))(
        eventJob('payment.paid', { sale_id: 9, payment_id: 4 }),
        't',
      ),
    ).rejects.toThrow('mail down');
    expect(onEvent).toHaveBeenCalledTimes(1);
    await expect(
      build('plain string')(
        eventJob('payment.paid', { sale_id: 9, payment_id: 4 }),
        't',
      ),
    ).rejects.toThrow('plain string');
    await expect(
      build('another string')(
        eventJob('online_order.placed', { sale_id: 9 }),
        't',
      ),
    ).rejects.toThrow('another string');
  });

  it('[BE-WRK-014] campaign mail is delivered like transactional mail, on its own queue', async () => {
    const deliver = jest.fn().mockResolvedValue({ status: 'sent' });
    const processors = buildProcessors({
      noop: false,
      retention,
      email: { deliver },
    });
    const message = {
      to: 'a@b.test',
      subject: 's',
      html: 'h',
      text: 't',
      kind: 'campaign',
    };
    await processors['email.campaign']!(
      {
        queueName: 'email.campaign',
        data: { message, idempotency_key: 'campaign:1:a@b.test' },
      } as unknown as Job,
      't',
    );
    expect(deliver).toHaveBeenCalledWith(message, 'campaign:1:a@b.test');
    expect(Object.keys(processors)).toEqual(
      expect.arrayContaining(['email.transactional', 'email.campaign']),
    );
  });

  it('[BE-WRK-106] open payments are looked at every minute, so a check due at 2 minutes is not 5 minutes late', () => {
    expect(PAYMENT_RECONCILE_SCHEDULE.pattern).toBe('* * * * *');
  });

  it('[BE-WRK-008] the domain poll job reads the due domains; where the mock lives in the API it is skipped', async () => {
    const result = { checked: 2, live: 1, released: 0, failed: 0 };
    const pollDue = jest.fn().mockResolvedValue(result);
    const run = (processors: ReturnType<typeof buildProcessors>) =>
      processors['system.maintenance']?.(
        job(DOMAIN_POLL_JOB, 'system.maintenance'),
        't',
      );
    await expect(
      run(buildProcessors({ noop: false, retention, domains: { pollDue } })),
    ).resolves.toEqual(result);
    expect(pollDue).toHaveBeenCalledTimes(1);
    await expect(
      run(buildProcessors({ noop: false, retention })),
    ).resolves.toEqual({ skipped: true });
  });

  it('[BE-WRK-009] the campaign tick starts due runs on a worker that has no automation engine', async () => {
    const tick = jest.fn().mockResolvedValue(1);
    const processors = buildProcessors({
      noop: false,
      retention,
      campaigns: { tick, processRun: jest.fn() },
    });
    await expect(
      processors['system.maintenance']?.(
        job(CAMPAIGN_TICK_JOB, 'system.maintenance'),
        't',
      ),
    ).resolves.toEqual({ campaigns: 1, scan: null, automations: null });
  });

  it('[BE-WRK-006] heartbeat keys sit under the Redis prefix and the pattern matches them', () => {
    const key = heartbeatKey('posbuzz', 'host.1');
    expect(key).toBe('posbuzz:worker:heartbeat:host.1');
    expect(heartbeatPattern('posbuzz')).toBe('posbuzz:worker:heartbeat:*');
  });

  it('[BE-EMAIL-050] with a mail provider the email.transactional queue sends for real, and the no-op only fills the other queues', async () => {
    const deliver = jest.fn().mockResolvedValue({ status: 'sent' });
    const processors = buildProcessors({
      noop: true,
      retention,
      email: { deliver },
    });
    expect(processors['email.transactional']).not.toBe(noopProcessor);
    expect(processors['sms.transactional']).toBe(noopProcessor);
    const data = { message: { to: 'a@b.com' }, idempotency_key: 'k' };
    await processors['email.transactional']?.(
      { ...job('login-code', 'email.transactional'), data } as unknown as Job,
      't',
    );
    expect(deliver).toHaveBeenCalledWith(data.message, 'k');
  });

  it('[BE-EMAIL-051] a permanent send failure goes to the dead letters at once; a retryable one is rethrown for the queue to retry', async () => {
    const deliver = jest.fn();
    const processors = buildProcessors({
      noop: false,
      retention,
      email: { deliver },
    });
    const run = () =>
      processors['email.transactional']?.(
        {
          ...job('x', 'email.transactional'),
          data: { message: {}, idempotency_key: 'k' },
        } as unknown as Job,
        't',
      );
    deliver.mockRejectedValueOnce(new EmailSendError('bad address', false));
    await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
    deliver.mockRejectedValueOnce(new EmailSendError('timeout', true));
    await expect(run()).rejects.not.toBeInstanceOf(UnrecoverableError);
  });

  describe('SMS queues', () => {
    const smsJob = (
      attemptsMade = 0,
      attempts: number | null = 5,
      moveToDelayed = jest.fn().mockResolvedValue(undefined),
    ) =>
      ({
        ...job('send', 'sms.transactional'),
        data: { message_id: '42' },
        attemptsMade,
        opts: attempts === null ? {} : { attempts },
        moveToDelayed,
      }) as unknown as Job;

    it('[BE-SMS-060] with an SMS provider both SMS queues send for real and the no-op only fills the other queues', async () => {
      const processMessage = jest.fn().mockResolvedValue({ result: 'sent' });
      const processors = buildProcessors({
        noop: true,
        retention,
        sms: { processMessage },
      });
      expect(processors['sms.transactional']).not.toBe(noopProcessor);
      expect(processors['sms.promotional']).not.toBe(noopProcessor);
      expect(processors['dlr.poll']).toBe(noopProcessor);
      await expect(
        processors['sms.promotional']?.(smsJob(), 't'),
      ).resolves.toEqual({ result: 'sent' });
      expect(processMessage).toHaveBeenCalledWith('42', { lastAttempt: false });
    });

    it('[BE-SMS-061] a platform kill switch moves the job back to delayed without using an attempt', async () => {
      const processMessage = jest.fn().mockResolvedValue({ result: 'paused' });
      const processors = buildProcessors({
        noop: false,
        retention,
        sms: { processMessage },
      });
      const moveToDelayed = jest.fn().mockResolvedValue(undefined);
      const before = Date.now();
      await expect(
        processors['sms.transactional']?.(smsJob(0, 5, moveToDelayed), 'tok'),
      ).rejects.toBeInstanceOf(DelayedError);
      const [when, token] = moveToDelayed.mock.calls[0] as [number, string];
      expect(token).toBe('tok');
      expect(when).toBeGreaterThanOrEqual(before + SMS_PAUSE_RECHECK_MS);
    });

    it('[BE-SMS-062] a send that never reached MiMSMS is rethrown for a retry, and goes to the dead letters on the last attempt', async () => {
      const processMessage = jest
        .fn()
        .mockRejectedValue(new SmsSendError('refused', 'transient'));
      const processors = buildProcessors({
        noop: false,
        retention,
        sms: { processMessage },
      });
      const early = processors['sms.transactional']?.(smsJob(1, 5), 't');
      await expect(early).rejects.toBeInstanceOf(SmsSendError);
      await expect(early).rejects.not.toBeInstanceOf(UnrecoverableError);
      expect(processMessage).toHaveBeenLastCalledWith('42', {
        lastAttempt: false,
      });
      await expect(
        processors['sms.transactional']?.(smsJob(4, 5), 't'),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(processMessage).toHaveBeenLastCalledWith('42', {
        lastAttempt: true,
      });
      // A job without an attempts setting counts as a single attempt
      await expect(
        processors['sms.transactional']?.(smsJob(0, null), 't'),
      ).rejects.toBeInstanceOf(UnrecoverableError);
    });

    it('[BE-SMS-063] any other error is rethrown as it is', async () => {
      const processMessage = jest.fn().mockRejectedValue(new Error('db down'));
      const processors = buildProcessors({
        noop: false,
        retention,
        sms: { processMessage },
      });
      await expect(
        processors['sms.transactional']?.(smsJob(4, 5), 't'),
      ).rejects.toThrow('db down');
    });

    it('[BE-SMS-064] the monthly free-credit job grants the credit for this Dhaka month, and is unknown without the SMS provider', async () => {
      const grantForAllShops = jest
        .fn()
        .mockResolvedValue({ granted: 2, failed: 0 });
      const withCredit = buildProcessors({
        noop: false,
        retention,
        freeCredit: { grantForAllShops },
      });
      await expect(
        withCredit['system.maintenance']?.(
          job(SMS_FREE_CREDIT_JOB, 'system.maintenance'),
          't',
        ),
      ).resolves.toEqual({ granted: 2, failed: 0 });
      expect(grantForAllShops).toHaveBeenCalledWith(
        expect.stringMatching(/^\d{4}-\d{2}$/),
      );
      const without = buildProcessors({ noop: false, retention });
      await expect(
        without['system.maintenance']?.(
          job(SMS_FREE_CREDIT_JOB, 'system.maintenance'),
          't',
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
    });

    it('[BE-SMS-065] the SMS housekeeping jobs run the monitor, the ledger check, the daily roll-up and the log retention; the delivery-report queue polls and sweeps; an unknown name fails for good', async () => {
      const smsOps = {
        delivery: { run: jest.fn().mockResolvedValue({ polled: 1 }) },
        monitor: {
          check: jest.fn().mockResolvedValue({ newAlerts: ['x'] }),
          verifyLedger: jest.fn().mockResolvedValue({ mismatches: [] }),
        },
        log: {
          rollup: jest.fn().mockResolvedValue(4),
          purgeOld: jest.fn().mockResolvedValue(7),
        },
        retentionMonths: 13,
      };
      const processors = buildProcessors({ noop: false, retention, smsOps });
      const run = (
        name: string,
        queue: 'system.maintenance' | 'dlr.poll' = 'system.maintenance',
      ) => processors[queue]?.(job(name, queue), 't');
      await expect(run(SMS_MASTER_MONITOR_JOB)).resolves.toEqual(['x']);
      await expect(run(SMS_VERIFY_LEDGER_JOB)).resolves.toEqual({
        mismatches: [],
      });
      await expect(run(SMS_DAILY_STATS_JOB)).resolves.toEqual({ rows: 4 });
      await expect(run(SMS_LOG_RETENTION_JOB)).resolves.toEqual({ deleted: 7 });
      expect(smsOps.log.purgeOld).toHaveBeenCalledWith(13);
      await expect(run(DLR_POLL_JOB, 'dlr.poll')).resolves.toEqual({
        polled: 1,
      });
      await expect(run('mystery', 'dlr.poll')).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
      await expect(run('mystery')).rejects.toBeInstanceOf(UnrecoverableError);
      const without = buildProcessors({ noop: false, retention });
      expect(without['dlr.poll']).toBeUndefined();
      await expect(
        without['system.maintenance']?.(
          job(SMS_MASTER_MONITOR_JOB, 'system.maintenance'),
          't',
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
    });

    it('[BE-SMS-066] a held job waits for the delay the service asks for (the sending window or the rate limit), or the default recheck', async () => {
      const moveToDelayed = jest.fn().mockResolvedValue(undefined);
      const make = (delayMs?: number) =>
        buildProcessors({
          noop: false,
          retention,
          sms: {
            processMessage: jest
              .fn()
              .mockResolvedValue({ result: 'paused', delayMs }),
          },
        });
      const sendJob = {
        id: '1',
        name: 'send',
        queueName: 'sms.promotional',
        data: { message_id: '9' },
        attemptsMade: 0,
        opts: { attempts: 3 },
        moveToDelayed,
      } as unknown as Job;
      await expect(
        make(4500)['sms.promotional']?.(sendJob, 'tok'),
      ).rejects.toBeInstanceOf(DelayedError);
      expect(moveToDelayed.mock.calls[0][0]).toBeGreaterThan(Date.now() + 4000);
      await expect(
        make(undefined)['sms.promotional']?.(sendJob, 'tok'),
      ).rejects.toBeInstanceOf(DelayedError);
      expect(moveToDelayed.mock.calls[1][0]).toBeGreaterThan(
        Date.now() + SMS_PAUSE_RECHECK_MS - 2000,
      );
    });
  });

  describe('invoice events on automation.evaluate', () => {
    const invoices = {
      onSaleCreated: jest.fn().mockResolvedValue({ sms: 'queued' }),
      onSaleReturned: jest.fn().mockResolvedValue({ sms: 'queued' }),
    };
    const event = (event_type: string, payload: object) =>
      ({
        id: '9',
        name: event_type,
        queueName: 'automation.evaluate',
        data: { consumer_id: 5, event_type, payload },
      }) as unknown as Job;
    beforeEach(() => {
      invoices.onSaleCreated.mockClear();
      invoices.onSaleReturned.mockClear();
    });

    it('[BE-INV-070] sale.created sends the invoice for that sale and shop', async () => {
      const processors = buildProcessors({ noop: true, retention, invoices });
      await processors['automation.evaluate']?.(
        event('sale.created', { sale_id: 12 }),
        't',
      );
      expect(invoices.onSaleCreated).toHaveBeenCalledWith(5, 12);
    });

    it('[BE-INV-071] sale.returned sends the updated invoice for the return', async () => {
      const processors = buildProcessors({ noop: true, retention, invoices });
      await processors['automation.evaluate']?.(
        event('sale.returned', { sale_id: 12, return_id: 3 }),
        't',
      );
      expect(invoices.onSaleReturned).toHaveBeenCalledWith(5, 12, 3);
    });

    it('[BE-INV-072] an event nobody handles yet finishes without doing anything', async () => {
      const processors = buildProcessors({ noop: true, retention, invoices });
      await expect(
        processors['automation.evaluate']?.(
          event('customer.created', { customer_id: 1 }),
          't',
        ),
      ).resolves.toEqual({ handled: false, event_type: 'customer.created' });
      expect(invoices.onSaleCreated).not.toHaveBeenCalled();
    });

    it('[BE-INV-073] a failure is thrown, so the queue retries it', async () => {
      invoices.onSaleCreated.mockRejectedValueOnce(new Error('db down'));
      const processors = buildProcessors({ noop: true, retention, invoices });
      await expect(
        processors['automation.evaluate']?.(
          event('sale.created', { sale_id: 12 }),
          't',
        ),
      ).rejects.toThrow('db down');
    });

    it('[BE-INV-074] without a message provider the queue keeps its no-op processor', () => {
      const processors = buildProcessors({ noop: true, retention });
      expect(processors['automation.evaluate']).toBe(noopProcessor);
    });
  });

  describe('campaigns and automations', () => {
    const campaigns = {
      processRun: jest.fn().mockResolvedValue({ result: 'completed' }),
      tick: jest.fn().mockResolvedValue({ started: 1, requeued: 0 }),
    };
    const automations = {
      onEvent: jest.fn().mockResolvedValue({ queued: 1 }),
      scanDueShops: jest.fn().mockResolvedValue({ shops: 1, queued: 2 }),
      processDue: jest.fn().mockResolvedValue({ sent: 3 }),
    };
    beforeEach(() => {
      for (const fn of [
        ...Object.values(campaigns),
        ...Object.values(automations),
      ]) {
        fn.mockClear();
      }
    });
    const event = (event_type: string, payload: object) =>
      ({
        id: '9',
        name: event_type,
        queueName: 'automation.evaluate',
        data: { consumer_id: 5, event_type, payload },
      }) as unknown as Job;

    it('[BE-CAMP-500] campaign.expand runs the run named in the job; a job without one is dead, not retried', async () => {
      const processors = buildProcessors({ noop: false, retention, campaigns });
      await processors['campaign.expand']?.(
        {
          id: '1',
          name: 'campaign.expand',
          data: { run_id: 4 },
        } as unknown as Job,
        't',
      );
      expect(campaigns.processRun).toHaveBeenCalledWith(4);
      await expect(
        processors['campaign.expand']?.(
          { id: '2', name: 'campaign.expand', data: {} } as unknown as Job,
          't',
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
    });

    it('[BE-CAMP-501] the minute tick starts due campaigns, scans the shops whose time has come and sends the due automation messages', async () => {
      const processors = buildProcessors({
        noop: false,
        retention,
        campaigns,
        automations,
      });
      const result = await processors['system.maintenance']?.(
        job(CAMPAIGN_TICK_JOB, 'system.maintenance'),
        't',
      );
      expect(campaigns.tick).toHaveBeenCalledTimes(1);
      expect(automations.scanDueShops).toHaveBeenCalledTimes(1);
      expect(automations.processDue).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        campaigns: { started: 1 },
        scan: { shops: 1 },
        automations: { sent: 3 },
      });
    });

    it('[BE-CAMP-502] without campaigns wired the tick does nothing and does not fail', async () => {
      const processors = buildProcessors({ noop: true, retention });
      await expect(
        processors['system.maintenance']?.(
          job(CAMPAIGN_TICK_JOB, 'system.maintenance'),
          't',
        ),
      ).resolves.toEqual({ skipped: true });
    });

    it('[BE-CAMP-503] a sale reaches both the invoice and the shop’s automations; automations alone also work', async () => {
      const invoices = {
        onSaleCreated: jest.fn().mockResolvedValue({ sms: 'queued' }),
        onSaleReturned: jest.fn(),
      };
      const both = buildProcessors({
        noop: false,
        retention,
        invoices,
        automations,
      });
      await both['automation.evaluate']?.(
        event('sale.created', { sale_id: 12 }),
        't',
      );
      expect(invoices.onSaleCreated).toHaveBeenCalledWith(5, 12);
      expect(automations.onEvent).toHaveBeenCalledWith(5, 'sale.created', {
        sale_id: 12,
      });
      const only = buildProcessors({ noop: false, retention, automations });
      await only['automation.evaluate']?.(
        event('online_order.status_changed', {
          sale_id: 3,
          to_status: 'DELIVERED',
        }),
        't',
      );
      expect(automations.onEvent).toHaveBeenLastCalledWith(
        5,
        'online_order.status_changed',
        { sale_id: 3, to_status: 'DELIVERED' },
      );
    });

    it('[BE-CAMP-504] a failing automation is thrown so the queue retries it', async () => {
      automations.onEvent.mockRejectedValueOnce(new Error('db down'));
      const processors = buildProcessors({
        noop: false,
        retention,
        automations,
      });
      await expect(
        processors['automation.evaluate']?.(
          event('sale.created', { sale_id: 1 }),
          't',
        ),
      ).rejects.toThrow('db down');
    });
  });

  describe('conversion events', () => {
    const conversion = (payload: object, attemptsMade = 0, attempts = 8) =>
      ({
        id: 'c1',
        name: 'conversion.purchase',
        queueName: 'conversion.send',
        attemptsMade,
        opts: { attempts },
        data: { consumer_id: 4, payload },
      }) as unknown as Job;

    it('[BE-TRK-050] the conversion queue sends the named conversion and tells the sender when it is the last attempt', async () => {
      const send = jest.fn().mockResolvedValue({ status: 'SENT' });
      const processors = buildProcessors({
        noop: false,
        retention,
        conversions: { send },
      });
      await processors['conversion.send']?.(
        conversion({ conversion_id: 9 }),
        't',
      );
      expect(send).toHaveBeenLastCalledWith(4, 9, { lastAttempt: false });
      await processors['conversion.send']?.(
        conversion({ conversion_id: 9 }, 7),
        't',
      );
      expect(send).toHaveBeenLastCalledWith(4, 9, { lastAttempt: true });
      // A job added without its own attempt count is a single try
      const bare = conversion({ conversion_id: 9 });
      (bare as unknown as { opts: object }).opts = {};
      await processors['conversion.send']?.(bare, 't');
      expect(send).toHaveBeenLastCalledWith(4, 9, { lastAttempt: true });
    });

    it('[BE-TRK-051] a job without a conversion id fails for good, and without the sender the queue has no processor', async () => {
      const send = jest.fn();
      const processors = buildProcessors({
        noop: false,
        retention,
        conversions: { send },
      });
      await expect(
        processors['conversion.send']?.(conversion({}), 't'),
      ).rejects.toThrow('conversion_id');
      expect(send).not.toHaveBeenCalled();
      expect(
        buildProcessors({ noop: false, retention })['conversion.send'],
      ).toBeUndefined();
    });
  });
});
