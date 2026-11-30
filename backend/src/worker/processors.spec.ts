import { DelayedError, UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { EmailSendError } from '../email/email.types';
import { QUEUE_NAMES } from '../queue/queue-registry';
import { SMS_PAUSE_RECHECK_MS } from '../sms/sms.service';
import { SmsSendError } from '../sms/sms.types';
import { heartbeatKey, heartbeatPattern } from './heartbeat';
import {
  DLR_POLL_JOB,
  ONLINE_HOLD_EXPIRY_JOB,
  OUTBOX_RETENTION_JOB,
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
});
