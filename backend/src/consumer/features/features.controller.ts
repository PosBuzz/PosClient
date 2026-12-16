import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from 'src/auth/guards/client.auth.guard';
import { FeatureService } from 'src/common/features/feature.service';
import { featureDefinition } from 'src/common/features/feature-keys';

/**
 * The signed-in shop's effective features (plan, changed by overrides), so the app can hide or lock menus a plan
 * does not include. Any signed-in user may read it: it holds no data beyond the shop's own entitlements, and the
 * server still checks `@RequireFeature` and permissions on every protected endpoint.
 */
@UseGuards(ClientAuthGuard)
@Controller('consumer/features')
export class FeaturesController {
  constructor(private readonly featureService: FeatureService) {}

  @Get()
  async list(@Req() req: Request) {
    const features = await this.featureService.list(
      Number(req?.user?.consumer_id),
    );
    return {
      features: features.map((feature) => ({
        key: feature.key,
        label: featureDefinition(feature.key)?.label ?? feature.key,
        limit: feature.limit,
      })),
    };
  }
}
