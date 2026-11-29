import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

export interface TestRedis {
  host: string;
  port: number;
  stop: () => Promise<void>;
}

/**
 * A real Redis for queue tests. Locally, point TEST_REDIS_URL at the redis-test service of docker-compose.test.yml
 * (redis://127.0.0.1:56379); without it the test starts a throwaway container, the way the Postgres harness does.
 * Every suite uses its own key prefix, so sharing one Redis between suites is safe.
 */
export async function startTestRedis(): Promise<TestRedis> {
  const url = process.env.TEST_REDIS_URL;
  if (url) {
    const parsed = new URL(url);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
      throw new Error('TEST_REDIS_URL must point at a local Redis.');
    }
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      stop: async () => undefined,
    };
  }
  const container: StartedTestContainer = await new GenericContainer(
    'redis:7.4.12-alpine',
  )
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
    .start();
  return {
    host: container.getHost(),
    port: container.getMappedPort(6379),
    stop: async () => {
      await container.stop();
    },
  };
}

export async function until<T>(
  probe: () => Promise<T | undefined | false>,
  what: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
