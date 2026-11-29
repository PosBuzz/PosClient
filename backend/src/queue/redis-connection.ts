import type { RedisOptions } from 'bullmq';
import { ConfigService } from '../config/config.service';

/**
 * ioredis settings for BullMQ. BullMQ builds its own connections from these, and its `prefix` option (not ioredis
 * `keyPrefix`, which BullMQ rejects) keeps the keys apart: see ConfigService.queuePrefix.
 *
 * - `producer`: the API and the relay add jobs. A call fails fast instead of waiting for Redis to return, so a Redis
 *   outage never makes an HTTP request hang (callers use the outbox, which retries).
 * - `worker`: BullMQ requires `maxRetriesPerRequest: null` for blocking worker connections, so they wait out an outage.
 */
export function redisOptions(
  config: ConfigService,
  role: 'producer' | 'worker',
): RedisOptions {
  const base: RedisOptions = {
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword || undefined,
    connectTimeout: 5000,
  };
  return role === 'worker'
    ? { ...base, maxRetriesPerRequest: null }
    : { ...base, enableOfflineQueue: false, maxRetriesPerRequest: 1 };
}
