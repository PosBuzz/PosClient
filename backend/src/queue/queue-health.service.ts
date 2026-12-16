import { Injectable } from '@nestjs/common';
import IORedis from 'ioredis';
import { ConfigService } from '../config/config.service';
import { redisOptions } from './redis-connection';
import { heartbeatPattern } from '../worker/heartbeat';

export interface QueueHealth {
  /** `disabled` while REDIS_ENABLED=false; otherwise whether Redis answered */
  status: 'disabled' | 'healthy' | 'unhealthy';
  /** Worker processes whose heartbeat is current. Informational: zero is not a failure (no worker is deployed yet). */
  workers: number;
}

/**
 * Answers "is the queue backend reachable, and is a worker alive" for /health. It reports words and a number only:
 * never a host, port, key or error text, because /health is public.
 */
@Injectable()
export class QueueHealthService {
  constructor(private readonly config: ConfigService) {}

  async check(): Promise<QueueHealth> {
    if (!this.config.redisEnabled) return { status: 'disabled', workers: 0 };
    // A fresh short-lived connection per check: nothing to leak, and an outage cannot leave a retrying client behind
    const redis = new IORedis({
      ...redisOptions(this.config, 'producer'),
      connectTimeout: 2000,
      commandTimeout: 2000,
      lazyConnect: true,
      retryStrategy: () => null,
    });
    redis.on('error', () => undefined);
    try {
      await redis.connect();
      await redis.ping();
      return {
        status: 'healthy',
        workers: await countKeys(
          redis,
          heartbeatPattern(this.config.redisPrefix),
        ),
      };
    } catch {
      return { status: 'unhealthy', workers: 0 };
    } finally {
      redis.disconnect();
    }
  }
}

async function countKeys(redis: IORedis, pattern: string): Promise<number> {
  let cursor = '0';
  let count = 0;
  do {
    const [next, keys] = await redis.scan(
      cursor,
      'MATCH',
      pattern,
      'COUNT',
      100,
    );
    cursor = next;
    count += keys.length;
  } while (cursor !== '0');
  return count;
}
