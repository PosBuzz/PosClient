import type IORedis from 'ioredis';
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

/** JSON that survives the BigInt ids and dates of database rows */
const readable = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value;

/**
 * Polls `probe` until it answers with something truthy, or throws after `timeoutMs`. `diagnose` is called only when the wait
 * times out and its answer is appended to the error, so a timeout on a busy CI runner says where the work stopped (which
 * rows, which queue) and not just that it did. It never changes what the test asserts; if it throws, the timeout still reports.
 */
export async function until<T>(
  probe: () => Promise<T | undefined | false>,
  what: string,
  timeoutMs = 15_000,
  diagnose?: () => Promise<unknown>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) {
      let state = '';
      if (diagnose) {
        try {
          state = `\nState when it timed out:\n${JSON.stringify(await diagnose(), readable, 2)}`;
        } catch (error) {
          state = `\n(The diagnostics failed too: ${(error as Error).message})`;
        }
      }
      throw new Error(`Timed out waiting for ${what}${state}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * How many jobs each BullMQ queue under `prefix` holds in each state (waiting, active, delayed, failed, completed ...), read
 * straight from Redis. Used by diagnostics: a job stuck in `wait` with no worker, or sitting in `failed`, shows at once.
 */
export async function queueSnapshot(
  redis: IORedis,
  prefix: string,
): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  const keys = await redis.keys(`${prefix}:bull:*`);
  for (const key of keys) {
    const [, queue, state] =
      key
        .slice(`${prefix}:bull:`.length)
        .match(
          /^(.+):(wait|active|delayed|failed|completed|paused|prioritized|waiting-children)$/,
        ) ?? [];
    if (!queue || !state) continue;
    const type = await redis.type(key);
    const size =
      type === 'list'
        ? await redis.llen(key)
        : type === 'zset'
          ? await redis.zcard(key)
          : type === 'set'
            ? await redis.scard(key)
            : 0;
    (out[queue] ??= {})[state] = size;
  }
  return out;
}
