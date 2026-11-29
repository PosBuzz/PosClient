import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { EmailSendError } from '../email/email.types';
import { QUEUE_NAMES } from '../queue/queue-registry';
import { heartbeatKey, heartbeatPattern } from './heartbeat';
import {
  OUTBOX_RETENTION_JOB,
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
});
