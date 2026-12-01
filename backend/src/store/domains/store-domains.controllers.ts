import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request } from 'express';
import { AdminPermission } from '../../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../../auth/guards/admin.auth.guard';
import { ClientAuthGuard } from '../../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { FeatureGuard } from '../../common/features/feature.guard';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { GroupPermission } from '../../common/features/permission-catalog';
import { RequireFeature } from '../../common/features/require-feature.decorator';
import { HasPermissions } from '../../decorators/hasPermissions.decorator';
import { AddStoreDomainDto, UpdateStoreSeoDto } from '../store-seo.dto';
import { StoreSeoService } from '../store-seo.service';
import { StoreService } from '../store.service';
import { SuspendDomainDto, AdminDomainsQueryDto } from './store-domains.dto';
import { StoreDomainsService } from './store-domains.service';
import { StorefrontRevalidateInterceptor } from '../storefront-revalidate.interceptor';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const actor = (req: Request) => ({
  userId: Number(req.user.id) || null,
  ip: req.ip ?? null,
});

/**
 * The shop's own website addresses (PLAN 4.3). The plan feature and the permission are checked on every request; adding an
 * address also needs the `online_store.custom_domains` feature (the service checks it again, so a shop cannot add one with
 * a stale token).
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store/domains')
export class StoreDomainsController {
  constructor(
    private readonly domains: StoreDomainsService,
    private readonly store: StoreService,
  ) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get()
  async list(@Req() req: Request) {
    await this.store.ensureStore(consumerId(req));
    return this.domains.list(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Post()
  async add(@Body() dto: AddStoreDomainDto, @Req() req: Request) {
    await this.store.ensureStore(consumerId(req));
    return this.domains.add(consumerId(req), dto.hostname, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Post(':id/check')
  check(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.domains.recheck(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Put(':id/primary')
  primary(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.domains.makePrimary(consumerId(req), id, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSettings])
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.domains.remove(consumerId(req), id, actor(req));
  }
}

/** The SEO & Google tab and the preview link */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store')
export class StoreSeoController {
  constructor(private readonly seo: StoreSeoService) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('seo')
  get(@Req() req: Request) {
    return this.seo.get(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStoreSeo])
  @Patch('seo')
  update(@Body() dto: UpdateStoreSeoDto, @Req() req: Request) {
    return this.seo.update(consumerId(req), dto, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreStorefrontEdit])
  @Post('preview-link')
  createPreview(@Req() req: Request) {
    return this.seo.createPreview(consumerId(req), actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreStorefrontEdit])
  @Delete('preview-link')
  revokePreview(@Req() req: Request) {
    return this.seo.revokePreview(consumerId(req), actor(req));
  }
}

/** Super-admin: every shop's custom domains, and the switch that turns one off (PLAN 4.3, Step 8) */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@Controller('admin/store/domains')
export class StoreDomainsAdminController {
  constructor(private readonly domains: StoreDomainsService) {}

  @HasPermissions([AdminPermission.show_consumers])
  @Get()
  list(@Query() query: AdminDomainsQueryDto) {
    return this.domains.adminList(query);
  }

  @HasPermissions([AdminPermission.modify_consumers])
  @Post(':id/suspend')
  suspend(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SuspendDomainDto,
    @Req() req: Request,
  ) {
    return this.domains.adminSuspend(id, Number(req.user.id), dto.note);
  }

  @HasPermissions([AdminPermission.modify_consumers])
  @Post(':id/resume')
  resume(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.domains.adminResume(id, Number(req.user.id));
  }
}
