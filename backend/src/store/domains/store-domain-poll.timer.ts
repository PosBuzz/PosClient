import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { StoreDomainSyncService } from './store-domain-sync.service';

/**
 * Polls custom domains from inside the API process where no worker does it: always for the in-memory mock (it lives in this
 * process) and for the real API when Redis is off (no worker runs, as on staging and production today, D-082). With a
 * worker and the real API the worker's job `store.domains-poll` does it instead.
 */
@Injectable()
export class StoreDomainPollTimer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(StoreDomainPollTimer.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sync: StoreDomainSyncService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    if (!this.sync.enabled || process.env.NODE_ENV === 'test') return;
    if (this.sync.pollsInWorker && this.config.redisEnabled) return;
    this.timer = setInterval(() => {
      this.sync
        .pollDue()
        .catch((error: Error) => this.logger.error(error.message));
    }, 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
