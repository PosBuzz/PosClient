import { UnrecoverableError } from 'bullmq';
import {
  ALL_QUEUE_NAMES,
  QUEUE_NAMES,
  QUEUE_SETTINGS,
  SYSTEM_QUEUE_NAMES,
  defaultJobOptions,
  isQueueName,
  jobIdFromKey,
} from './queue-registry';

describe('queue registry (PLAN section 20.1)', () => {
  it('[BE-QUE-001] the business queues are the eleven of the plan and the conversion queue, in order', () => {
    expect([...QUEUE_NAMES]).toEqual([
      'sms.transactional',
      'sms.promotional',
      'email.transactional',
      'email.campaign',
      'campaign.expand',
      'automation.evaluate',
      'dlr.poll',
      'payment.reconcile',
      'domain.poll',
      'stock-hold.expire',
      'webhook.process',
      'conversion.send',
    ]);
    expect(ALL_QUEUE_NAMES).toEqual([...QUEUE_NAMES, ...SYSTEM_QUEUE_NAMES]);
    expect(new Set(ALL_QUEUE_NAMES).size).toBe(ALL_QUEUE_NAMES.length);
  });

  it('[BE-QUE-002] every queue has its own sane concurrency, attempts and retention', () => {
    for (const name of ALL_QUEUE_NAMES) {
      const settings = QUEUE_SETTINGS[name];
      expect(settings.concurrency).toBeGreaterThanOrEqual(1);
      expect(settings.attempts).toBeGreaterThanOrEqual(1);
      expect(settings.keepCompleted.age).toBeGreaterThan(0);
      expect(settings.keepFailed.age).toBeGreaterThanOrEqual(
        settings.keepCompleted.age,
      );
    }
    // Transactional messages never queue behind bulk work
    expect(QUEUE_SETTINGS['sms.transactional'].concurrency).toBeGreaterThan(
      QUEUE_SETTINGS['sms.promotional'].concurrency,
    );
    expect(QUEUE_SETTINGS['sms.transactional'].backoffMs).toBeLessThan(
      QUEUE_SETTINGS['sms.promotional'].backoffMs,
    );
  });

  it('[BE-QUE-003] the dead-letter record is kept for 30 days and never retried', () => {
    const dead = QUEUE_SETTINGS['system.dead-letter'];
    expect(dead.attempts).toBe(1);
    expect(dead.keepFailed.age).toBe(30 * 24 * 3600);
    expect(dead.keepCompleted.age).toBe(30 * 24 * 3600);
  });

  it('[BE-QUE-004] default job options retry with exponential backoff and keep copies, not references', () => {
    const options = defaultJobOptions('payment.reconcile');
    expect(options).toEqual({
      attempts: 8,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: QUEUE_SETTINGS['payment.reconcile'].keepCompleted,
      removeOnFail: QUEUE_SETTINGS['payment.reconcile'].keepFailed,
    });
    expect(options.removeOnFail).not.toBe(
      QUEUE_SETTINGS['payment.reconcile'].keepFailed,
    );
    for (const name of ALL_QUEUE_NAMES) {
      expect(defaultJobOptions(name).backoff.type).toBe('exponential');
    }
  });

  it('[BE-QUE-005] isQueueName accepts business queues only', () => {
    expect(isQueueName('dlr.poll')).toBe(true);
    expect(isQueueName('system.maintenance')).toBe(false);
    expect(isQueueName('nope')).toBe(false);
  });

  it('[BE-QUE-006] a job id made from an idempotency key never contains a colon or looks like an integer', () => {
    for (const key of [
      'invoice:42:sms',
      'automation:7:99:2026-11-30',
      '12345',
      '007',
      '100%',
      'plain-key',
    ]) {
      const id = jobIdFromKey(key);
      expect(id).not.toContain(':');
      expect(`${parseInt(id, 10)}`).not.toBe(id);
    }
    expect(jobIdFromKey('invoice:42:sms')).toBe('invoice%3A42%3Asms');
    expect(jobIdFromKey('12345')).toBe('%i12345');
  });

  it('[BE-QUE-007] different keys never share a job id and the same key always does', () => {
    const keys = ['a:b', 'a%3Ab', '%3A', ':', '5', '%i5', '%25', '%', 'a:b:c'];
    const ids = keys.map(jobIdFromKey);
    expect(new Set(ids).size).toBe(keys.length);
    expect(jobIdFromKey('a:b')).toBe(jobIdFromKey('a:b'));
  });

  it('[BE-QUE-008] an empty idempotency key is refused', () => {
    expect(() => jobIdFromKey('')).toThrow('An idempotency key is required.');
  });

  it('[BE-QUE-009] UnrecoverableError is available from bullmq for processors that must skip retries', () => {
    expect(new UnrecoverableError('x').name).toBe('UnrecoverableError');
  });
});
