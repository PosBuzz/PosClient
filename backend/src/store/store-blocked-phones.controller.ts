import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from '../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { FeatureGuard } from '../common/features/feature.guard';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { GroupPermission } from '../common/features/permission-catalog';
import { RequireFeature } from '../common/features/require-feature.decorator';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { StoreBlockedPhonesService } from './store-blocked-phones.service';
import { BlockPhoneDto } from './store.dto';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const actor = (req: Request) => ({
  userId: Number(req.user.id) || null,
  ip: req.ip ?? null,
});

/** Phone numbers the web checkout refuses: for the people who handle web orders */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@HasPermissions([GroupPermission.onlineStoreOrders])
@Controller('consumer/store/blocked-phones')
export class StoreBlockedPhonesController {
  constructor(private readonly blocked: StoreBlockedPhonesService) {}

  @HasPermissions([GroupPermission.onlineStoreOrdersView])
  @Get()
  list(@Req() req: Request) {
    return this.blocked.list(consumerId(req));
  }

  @Post()
  add(@Body() dto: BlockPhoneDto, @Req() req: Request) {
    return this.blocked.add(consumerId(req), dto, actor(req));
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.blocked.remove(consumerId(req), id, actor(req));
  }
}
