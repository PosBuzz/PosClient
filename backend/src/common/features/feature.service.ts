import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { errorStack } from '../utils/error.util';
import { FEATURE_CACHE, FeatureCache } from './feature-cache';
import {
  EffectiveFeature,
  enforceEntitlements,
  loadEffectiveFeatures,
} from './entitlements';

/** How long a shop's effective features are kept (PLAN section 8.2: 60 seconds, and invalidated on change). */
export const FEATURE_CACHE_TTL_MS = 60_000;
/** How often expired overrides are swept, until the worker from step 1d takes the job. */
export const OVERRIDE_SWEEP_INTERVAL_MS = 10 * 60_000;
/** A periodic sweep looks this far back for overrides that ran out (a start-up sweep looks at all of them). */
const SWEEP_LOOKBACK_MS = 25 * 60 * 60_000;

const cacheKey = (consumerId: number) => `features:consumer:${consumerId}`;

@Injectable()
export class FeatureService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FeatureService.name);
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FEATURE_CACHE) private readonly cache: FeatureCache,
  ) {}

  /** Effective features of a shop (override beats plan), cached for a short time. */
  async list(consumerId: number): Promise<EffectiveFeature[]> {
    const cached = await this.cache.get<EffectiveFeature[]>(
      cacheKey(consumerId),
    );
    if (cached) return cached;
    const features = [
      ...(await loadEffectiveFeatures(this.prisma, consumerId)).values(),
    ];
    await this.cache.set(cacheKey(consumerId), features, FEATURE_CACHE_TTL_MS);
    return features;
  }

  async has(consumerId: number, key: string): Promise<boolean> {
    return (await this.list(consumerId)).some((feature) => feature.key === key);
  }

  /**
   * The limit of a feature: a number, or null for unlimited. A feature the shop does not have has a limit of 0, so
   * `count < limit` checks stay correct without a separate `has` call; check `has` first to tell the two apart.
   */
  async limit(consumerId: number, key: string): Promise<number | null> {
    const feature = (await this.list(consumerId)).find((f) => f.key === key);
    return feature ? feature.limit : 0;
  }

  /** Call after anything that changes one shop's features (override, plan change). */
  async invalidateConsumer(consumerId: number): Promise<void> {
    await this.cache.delete(cacheKey(consumerId));
  }

  /** Call after a plan's features change: any shop on that plan may be affected. */
  async invalidateAll(): Promise<void> {
    await this.cache.clear();
  }

  /**
   * An override that ran out turns its feature off at once (the cache is short and `list` ignores it), but the
   * roles of that shop still hold the feature's permissions until this runs. It removes them (PLAN section 8.4); when what ran out was an override that had switched a plan feature off, the Admin role gets the permissions back.
   * `sinceMs` limits the search to overrides that expired recently; omit it to look at all of them.
   */
  async sweepExpiredOverrides(
    now: Date = new Date(),
    sinceMs?: number,
  ): Promise<number[]> {
    const expired = await this.prisma.consumerFeatureOverride.findMany({
      where: {
        expires_at: {
          lte: now,
          ...(sinceMs === undefined
            ? {}
            : { gt: new Date(now.getTime() - sinceMs) }),
        },
      },
      select: { consumer_id: true },
      distinct: ['consumer_id'],
    });
    const consumerIds = expired.map((row) => row.consumer_id);
    for (const consumerId of consumerIds) {
      await this.prisma.$transaction((tx) =>
        enforceEntitlements(tx, consumerId, { grantAdmin: true, now }),
      );
      await this.invalidateConsumer(consumerId);
    }
    return consumerIds;
  }

  onApplicationBootstrap(): void {
    // Tests drive the sweep themselves; a timer would keep the process open
    if (process.env.NODE_ENV === 'test') return;
    const run = (sinceMs?: number) =>
      this.sweepExpiredOverrides(new Date(), sinceMs).catch((error) =>
        this.logger.error(
          'Sweeping expired overrides failed',
          errorStack(error),
        ),
      );
    void run();
    this.sweepTimer = setInterval(
      () => void run(SWEEP_LOOKBACK_MS),
      OVERRIDE_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }
}
