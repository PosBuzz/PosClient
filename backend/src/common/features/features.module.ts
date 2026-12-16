import { Global, Module } from '@nestjs/common';
import { FEATURE_CACHE, InMemoryFeatureCache } from './feature-cache';
import { FeatureGuard } from './feature.guard';
import { FeatureService } from './feature.service';

@Global()
@Module({
  providers: [
    { provide: FEATURE_CACHE, useFactory: () => new InMemoryFeatureCache() },
    FeatureService,
    FeatureGuard,
  ],
  exports: [FeatureService, FeatureGuard, FEATURE_CACHE],
})
export class FeaturesModule {}
