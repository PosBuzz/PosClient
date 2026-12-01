import {
  Body,
  Controller,
  Get,
  Patch,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from '../../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { FeatureGuard } from '../../common/features/feature.guard';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { GroupPermission } from '../../common/features/permission-catalog';
import { RequireFeature } from '../../common/features/require-feature.decorator';
import { HasPermissions } from '../../decorators/hasPermissions.decorator';
import { StorefrontRevalidateInterceptor } from '../storefront-revalidate.interceptor';
import { CampaignReportService } from './campaign-report.service';
import { TrackingSettingsService } from './tracking-settings.service';
import { CampaignReportQueryDto, UpdateTrackingDto } from './tracking.dto';

const consumerId = (req: Request) => Number(req.user.consumer_id);

/** Online Store -> Tracking & Attribution. Plan-gated and permission-checked on every call. */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store/tracking')
export class StoreTrackingController {
  constructor(
    private readonly settings: TrackingSettingsService,
    private readonly reports: CampaignReportService,
  ) {}

  @HasPermissions([GroupPermission.onlineStoreMarketing])
  @Get()
  get(@Req() req: Request) {
    return this.settings.get(consumerId(req));
  }

  /** These ids decide where customers' data goes, and the token is a key: both permissions, like gateway keys */
  @HasPermissions([
    GroupPermission.onlineStoreMarketing,
    GroupPermission.onlineStoreSecrets,
  ])
  @Patch()
  update(@Body() dto: UpdateTrackingDto, @Req() req: Request) {
    return this.settings.update(consumerId(req), dto, {
      userId: Number(req.user.id) || null,
      ip: req.ip ?? null,
    });
  }

  @HasPermissions([GroupPermission.onlineStoreMarketing])
  @Get('campaigns')
  campaigns(@Query() query: CampaignReportQueryDto, @Req() req: Request) {
    return this.reports.report(
      consumerId(req),
      query.from,
      query.to,
      query.group_by,
    );
  }
}
