import type { Queue } from 'bullmq';
import { ConfigService } from '../config/config.service';
import { QueueUnavailableError } from './queue.errors';
import { QueueFactory, QueueService, bullQueueFactory } from './queue.service';
import { Queue as BullQueue } from 'bullmq';

jest.mock('bullmq', () => ({
  ...jest.requireActual('bullmq'),
  Queue: jest.fn(),
}));

const connections: { on: jest.Mock; quit: jest.Mock; disconnect: jest.Mock }[] =
  [];
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => {
    const connection = {
      on: jest.fn(),
      quit: jest.fn().mockResolvedValue('OK'),
      disconnect: jest.fn(),
    };
    connections.push(connection);
    return connection;
  }),
}));

function fakeQueue() {
  return {
    getJob: jest.fn().mockResolvedValue(undefined),
    add: jest.fn().mockResolvedValue({}),
    getJobCounts: jest.fn().mockResolvedValue({ waiting: 2, failed: 1 }),
    close: jest.fn().mockResolvedValue(undefined),
  };
}

function build(enabled = true) {
  const queues: ReturnType<typeof fakeQueue>[] = [];
  const factory: QueueFactory = jest.fn(() => {
    const queue = fakeQueue();
    queues.push(queue);
    return queue as unknown as Queue;
  });
  const config = {
    redisEnabled: enabled,
    queuePrefix: 'test:bull',
    redisHost: '127.0.0.1',
    redisPort: 6379,
    redisPassword: undefined,
  } as unknown as ConfigService;
  return { service: new QueueService(config, factory), factory, queues };
}

describe('QueueService', () => {
  beforeEach(() => {
    connections.length = 0;
  });

  it('[BE-QUE-020] {QueueService.isEnabled} follows REDIS_ENABLED', () => {
    expect(build(true).service.isEnabled()).toBe(true);
    expect(build(false).service.isEnabled()).toBe(false);
  });

  it('[BE-QUE-021] {QueueService.getQueue} (happy-path) builds each queue once over one shared connection', () => {
    const { service, factory } = build();
    const a = service.getQueue('dlr.poll');
    expect(service.getQueue('dlr.poll')).toBe(a);
    service.getQueue('domain.poll');
    expect(factory).toHaveBeenCalledTimes(2);
    expect(connections).toHaveLength(1);
    // The error listener swallows connection errors (the call that needs Redis reports them)
    expect(connections[0].on.mock.calls[0][1]()).toBeUndefined();
    expect(connections[0].on).toHaveBeenCalledWith(
      'error',
      expect.any(Function),
    );
    expect(factory).toHaveBeenCalledWith(
      'dlr.poll',
      connections[0],
      'test:bull',
    );
  });

  it('[BE-QUE-022] {QueueService.getQueue} (failure) refuses to open anything while Redis is off', () => {
    const { service, factory } = build(false);
    expect(() => service.getQueue('dlr.poll')).toThrow(QueueUnavailableError);
    expect(factory).not.toHaveBeenCalled();
    expect(connections).toHaveLength(0);
  });

  it('[BE-QUE-023] {QueueService.enqueue} (happy-path) uses the idempotency key as the job id and passes delay and priority', async () => {
    const { service, queues } = build();
    const result = await service.enqueue(
      'sms.transactional',
      'send',
      { to: 'x' },
      { idempotencyKey: 'invoice:42:sms', delayMs: 500, priority: 2 },
    );
    expect(result).toEqual({ jobId: 'invoice%3A42%3Asms', duplicate: false });
    expect(queues[0].add).toHaveBeenCalledWith(
      'send',
      { to: 'x' },
      { jobId: 'invoice%3A42%3Asms', delay: 500, priority: 2 },
    );
    await service.enqueue(
      'sms.transactional',
      'send',
      {},
      { idempotencyKey: 'k' },
    );
    expect(queues[0].add).toHaveBeenLastCalledWith('send', {}, { jobId: 'k' });
  });

  it('[BE-QUE-024] {QueueService.enqueue} (happy-path) reports a repeat of the same key as a duplicate', async () => {
    const { service, queues } = build();
    queues.length = 0;
    await service.enqueue('dlr.poll', 'poll', {}, { idempotencyKey: 'poll:1' });
    queues[0].getJob.mockResolvedValue({ id: 'poll%3A1' });
    const second = await service.enqueue(
      'dlr.poll',
      'poll',
      {},
      {
        idempotencyKey: 'poll:1',
      },
    );
    expect(second).toEqual({ jobId: 'poll%3A1', duplicate: true });
    expect(queues[0].add.mock.calls[1][2].jobId).toBe('poll%3A1');
  });

  it('[BE-QUE-025] {QueueService.enqueue} (failure) rejects while Redis is off and without a key', async () => {
    await expect(
      build(false).service.enqueue(
        'dlr.poll',
        'poll',
        {},
        { idempotencyKey: 'k' },
      ),
    ).rejects.toBeInstanceOf(QueueUnavailableError);
    await expect(
      build().service.enqueue('dlr.poll', 'poll', {}, { idempotencyKey: '' }),
    ).rejects.toThrow('An idempotency key is required.');
  });

  it('[BE-QUE-026] {QueueService.counts} (happy-path) lists every business queue with zeros for missing states', async () => {
    const { service, queues } = build();
    service.getQueue('sms.transactional');
    queues[0].getJobCounts.mockResolvedValueOnce({});
    const counts = await service.counts();
    expect(counts['sms.transactional']).toEqual({
      waiting: 0,
      active: 0,
      delayed: 0,
      failed: 0,
      completed: 0,
    });
    expect(Object.keys(counts)).toHaveLength(12);
    expect(counts['dlr.poll']).toEqual({
      waiting: 2,
      active: 0,
      delayed: 0,
      failed: 1,
      completed: 0,
    });
  });

  it('[BE-QUE-027] closing the service closes its queues and quits the connection, and survives a failed quit', async () => {
    const { service, queues } = build();
    service.getQueue('dlr.poll');
    connections[0].quit.mockRejectedValueOnce(new Error('gone'));
    await service.onModuleDestroy();
    expect(queues[0].close).toHaveBeenCalled();
    expect(connections[0].disconnect).toHaveBeenCalled();
    await service.onModuleDestroy();
    const idle = build();
    await expect(idle.service.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('[BE-QUE-028] closing after a clean quit does not force a disconnect', async () => {
    const { service } = build();
    service.getQueue('dlr.poll');
    await service.onModuleDestroy();
    expect(connections[0].quit).toHaveBeenCalled();
    expect(connections[0].disconnect).not.toHaveBeenCalled();
  });

  it('[BE-QUE-029] the BullMQ factory applies the queue defaults and the shared key prefix', () => {
    const connection = {} as never;
    bullQueueFactory('email.campaign', connection, 'p:bull');
    expect(BullQueue).toHaveBeenCalledWith('email.campaign', {
      connection,
      prefix: 'p:bull',
      defaultJobOptions: expect.objectContaining({
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
      }),
    });
  });
});
