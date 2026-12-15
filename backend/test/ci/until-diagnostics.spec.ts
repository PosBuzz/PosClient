import type IORedis from 'ioredis';
import { jobSnapshot, queueSnapshot, until } from '../helpers/redis';

// `until` is the wait the queue and worker integration specs use. A timeout on a busy CI runner used to say only that it timed
// out; with a `diagnose` callback it also says where the work stopped. These tests keep that from rotting.
describe('the integration wait helper and its diagnostics', () => {
  it('[BE-HELP-001] answers at once with the value, and never calls the diagnostics', async () => {
    const diagnose = jest.fn();
    await expect(until(async () => 'done', 'x', 1_000, diagnose)).resolves.toBe(
      'done',
    );
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('[BE-HELP-002] a timeout keeps its first line and appends the state, with database ids and dates readable', async () => {
    const error = await until(
      async () => false,
      'the invoice SMS to be sent',
      120,
      async () => ({
        outbox_event: {
          id: 12345678901234567890n,
          status: 'PENDING',
          attempts: 3,
        },
        queues: { sms: { wait: 1 } },
      }),
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message.split('\n')[0]).toBe(
      'Timed out waiting for the invoice SMS to be sent',
    );
    expect(message).toContain('State when it timed out:');
    expect(message).toContain('"id": "12345678901234567890"');
    expect(message).toContain('"status": "PENDING"');
    expect(message).toContain('"wait": 1');
  });

  it('[BE-HELP-003] a diagnostics callback that fails does not hide the timeout', async () => {
    const error = await until(
      async () => undefined,
      'a thing',
      120,
      async () => {
        throw new Error('database is gone');
      },
    ).catch((e: Error) => e);
    expect((error as Error).message).toContain('Timed out waiting for a thing');
    expect((error as Error).message).toContain(
      'The diagnostics failed too: database is gone',
    );
  });

  it('[BE-HELP-004] without a diagnostics callback the message is exactly what it was', async () => {
    const error = await until(async () => false, 'a thing', 120).catch(
      (e: Error) => e,
    );
    expect((error as Error).message).toBe('Timed out waiting for a thing');
  });

  it('[BE-HELP-005] the queue snapshot counts the jobs of each queue by state and ignores everything else under the prefix', async () => {
    const data: Record<string, [string, number]> = {
      'p:bull:sms:wait': ['list', 2],
      'p:bull:sms:active': ['list', 1],
      'p:bull:sms:delayed': ['zset', 4],
      'p:bull:invoice:failed': ['zset', 1],
      'p:bull:invoice:completed': ['zset', 7],
      'p:bull:invoice:123': ['hash', 0],
      'p:bull:invoice:meta': ['hash', 0],
      'p:bull:sms:id': ['string', 0],
    };
    const redis = {
      keys: async () => Object.keys(data),
      type: async (key: string) => data[key][0],
      llen: async (key: string) => data[key][1],
      zcard: async (key: string) => data[key][1],
      scard: async (key: string) => data[key][1],
    } as unknown as IORedis;
    expect(await queueSnapshot(redis, 'p')).toEqual({
      sms: { wait: 2, active: 1, delayed: 4 },
      invoice: { failed: 1, completed: 7 },
    });
  });

  it('[BE-HELP-006] the job snapshot lists each job with its event, shop, answer and failure, and skips queue bookkeeping', async () => {
    const hashes: Record<string, Record<string, string>> = {
      'p:bull:automation.evaluate:sale.created%3A2': {
        name: 'sale.created',
        data: JSON.stringify({ event_type: 'sale.created', consumer_id: 1 }),
        returnvalue: JSON.stringify({ skipped: 'no_balance_default_off' }),
        attemptsMade: '1',
        processedOn: '1797371045122',
        finishedOn: '1797371045130',
      },
      'p:bull:sms.transactional:7': {
        name: 'send',
        data: 'not json',
        failedReason: 'provider down',
        attemptsMade: '3',
      },
      'p:bull:automation.evaluate:meta': { name: 'ignored' },
      'p:bull:automation.evaluate:repeat:abc': { name: 'ignored' },
      'p:bull:automation.evaluate:wait': {},
    };
    const redis = {
      keys: async () => [
        ...Object.keys(hashes),
        'p:bull:automation.evaluate:id',
      ],
      type: async (key: string) => (key.endsWith(':wait') ? 'list' : 'hash'),
      hmget: async (key: string, ...fields: string[]) =>
        fields.map((f) => hashes[key][f] ?? null),
    } as unknown as IORedis;
    expect(await jobSnapshot(redis, 'p')).toEqual([
      {
        queue: 'automation.evaluate',
        id: 'sale.created:2',
        event: 'sale.created',
        consumer_id: 1,
        attempts: 1,
        returned: { skipped: 'no_balance_default_off' },
        failed: null,
        processed_at: '2026-12-15T21:44:05.122Z',
        finished_at: '2026-12-15T21:44:05.130Z',
      },
      {
        queue: 'sms.transactional',
        id: '7',
        event: undefined,
        consumer_id: undefined,
        attempts: 3,
        returned: null,
        failed: 'provider down',
        processed_at: null,
        finished_at: null,
      },
    ]);
  });
});
