import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from '../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { FeatureGuard } from '../common/features/feature.guard';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { GroupPermission } from '../common/features/permission-catalog';
import { RequireFeature } from '../common/features/require-feature.decorator';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { ChooseOnlineBranchDto, UpdateStoreSettingsDto } from './store.dto';
import { StoreActor, StoreService } from './store.service';
import { StorefrontRevalidateInterceptor } from './storefront-revalidate.interceptor';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const actor = (req: Request): StoreActor => ({
  userId: Number(req.user.id) || null,
  ip: req.ip ?? null,
});

/**
 * The shop's Online Store settings (PLAN sections 7 and 8): the feature check runs on every request, so a shop whose plan
 * lost the Online Store is refused even with a token issued before.
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store')
export class StoreController {
  constructor(private readonly store: StoreService) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('settings')
  getSettings(@Req() req: Request) {
    return this.store.getSettings(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Patch('settings')
  updateSettings(@Body() dto: UpdateStoreSettingsDto, @Req() req: Request) {
    return this.store.updateSettings(consumerId(req), dto, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStorePublish])
  @Post('publish')
  publish(@Req() req: Request) {
    return this.store.publish(consumerId(req), actor(req));
  }

  @HasPermissions([GroupPermission.onlineStorePublish])
  @Post('unpublish')
  unpublish(@Req() req: Request) {
    return this.store.unpublish(consumerId(req), actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Put('online-branch')
  chooseOnlineBranch(@Body() dto: ChooseOnlineBranchDto, @Req() req: Request) {
    return this.store.chooseOnlineBranch(
      consumerId(req),
      dto.branch_id,
      actor(req),
    );
  }
}
