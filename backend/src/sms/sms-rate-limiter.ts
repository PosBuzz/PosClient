import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import IORedis from 'ioredis';
import { errorMessage } from '../common/utils/error.util';
import { ConfigService } from '../config/config.service';
import { redisOptions } from '../queue/redis-connection';

/**
 * The per-provider call limiter of PLAN section 20.2 ("each provider has a global limit; MiMSMS's real limit is
 * undocumented, so it is configurable"). It is a one-second window shared by every worker: with Redis the counter lives
 * there; without it (inline sending in one process) it is kept in memory. `acquire` answers 0 to go ahead, or how many
 * milliseconds to wait. It fails open: a Redis hiccup must not stop invoice SMS.
 */
@Injectable()
export class SmsRateLimiter implements OnModuleDestroy {
  private readonly logger = new Logger(SmsRateLimiter.name);
  private redis?: IORedis;
  private local = { second: 0, count: 0 };

  constructor(private readonly config: ConfigService) {}

  async acquire(provider: string, now: number = Date.now()): Promise<number> {
    const limit = this.config.smsProviderRatePerSecond;
    if (limit <= 0) return 0;
    const second = Math.floor(now / 1000);
    const waitMs = (second + 1) * 1000 - now;
    if (!this.config.redisEnabled) {
      if (this.local.second !== second) this.local = { second, count: 0 };
      this.local.count += 1;
      return this.local.count > limit ? waitMs : 0;
    }
    try {
      this.redis ??= new IORedis({
        ...redisOptions(this.config, 'producer'),
        enableOfflineQueue: true,
      });
      this.redis.on('error', () => undefined);
      const key = `${this.config.redisPrefix}:smsrate:${provider}:${second}`;
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.pexpire(key, 3000);
      return count > limit ? waitMs : 0;
    } catch (error) {
      this.logger.warn(`Rate limiter unavailable: ${errorMessage(error)}`);
      return 0;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
