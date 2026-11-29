import { HttpStatus } from '@nestjs/common';
import { createTestApp } from '../helpers/app';
import { resetDb, disconnect } from '../helpers/db';
import { api } from '../helpers/http';
import { QueueService } from '../../src/queue/queue.service';
import { QueueHealthService } from '../../src/queue/queue-health.service';
import { QueueUnavailableError } from '../../src/queue/queue.errors';
import { WorkerRuntimeService } from '../../src/worker/worker-runtime.service';
import { OutboxRelayService } from '../../src/outbox/outbox-relay.service';
import type { ConfigService } from '../../src/config/config.service';

// The harness runs with REDIS_ENABLED=false and an unreachable Redis (127.0.0.1:9): the API must behave as before Step 1d.
describe('queues with Redis switched off', () => {
  beforeEach(resetDb);
  afterAll(disconnect);

  it('[BE-QUE-110] the API boots with REDIS_ENABLED=false, reports the queue as disabled and runs no processors or relay', async () => {
    const { app, moduleRef } = await createTestApp();
    try {
      const response = await api(app).anonymous().get('/health');
      expect(response.status).toBe(HttpStatus.OK);
      expect(response.body).toMatchObject({
        status: 'ok',
        services: {
          database: { status: 'healthy' },
          redis: { status: 'disabled' },
          queue: { status: 'disabled', workers: 0 },
        },
      });
      // Processors and the relay exist only in WorkerModule
      expect(() =>
        moduleRef.get(WorkerRuntimeService, { strict: false }),
      ).toThrow();
      expect(() =>
        moduleRef.get(OutboxRelayService, { strict: false }),
      ).toThrow();
      const queues = moduleRef.get(QueueService);
      expect(queues.isEnabled()).toBe(false);
      await expect(
        queues.enqueue('dlr.poll', 'poll', {}, { idempotencyKey: 'x' }),
      ).rejects.toBeInstanceOf(QueueUnavailableError);
    } finally {
      await app.close();
    }
  });

  it('[BE-QUE-111] {QueueHealthService.check} (failure) an unreachable Redis is reported as unhealthy without leaking its address or the error', async () => {
    const config = {
      redisEnabled: true,
      redisHost: '127.0.0.1',
      redisPort: 9,
      redisPassword: 'super-secret',
      redisPrefix: 'posbuzz_test',
    } as unknown as ConfigService;
    const health = await new QueueHealthService(config).check();
    expect(health).toEqual({ status: 'unhealthy', workers: 0 });
    expect(JSON.stringify(health)).not.toMatch(
      /127\.0\.0\.1|super-secret|ECONNREFUSED/,
    );
  });

  it('[BE-QUE-112] {QueueHealthService.check} (happy-path) answers disabled without opening a connection when REDIS_ENABLED=false', async () => {
    const config = { redisEnabled: false } as unknown as ConfigService;
    await expect(new QueueHealthService(config).check()).resolves.toEqual({
      status: 'disabled',
      workers: 0,
    });
  });

  it('[BE-QUE-113] {QueueHealthService.check} (failure) the API marks itself degraded when the queue backend is switched on but down', async () => {
    const { app, moduleRef } = await createTestApp({
      overrides: [
        [
          QueueHealthService,
          { check: async () => ({ status: 'unhealthy', workers: 0 }) },
        ],
      ],
    });
    try {
      const response = await api(app).anonymous().get('/health');
      expect(response.body.status).toBe('degraded');
      expect(response.body.services.queue.status).toBe('unhealthy');
      expect(moduleRef.get(QueueHealthService)).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
