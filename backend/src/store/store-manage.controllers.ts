import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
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
import { UpdateCollectionDto } from './store-collections.dto';
import { StoreCollectionsService } from './store-collections.service';
import { RegisterStoreMediaDto } from './store-media.dto';
import { StoreMediaService } from './store-media.service';
import {
  ListStoreProductsDto,
  PublishProductsDto,
  SaveStoreProductDto,
} from './store-products.dto';
import { StoreProductsService } from './store-products.service';
import { SaveSiteDto } from './store-site.dto';
import { StoreSiteService } from './store-site.service';
import { StorefrontRevalidateInterceptor } from './storefront-revalidate.interceptor';

/**
 * The POS screens of the Online Store: products, collections, pictures and the site's content. Like `StoreController`,
 * every route checks the plan feature and the caller's online-store permission on each request, and the shop is always
 * the signed-in one.
 */
const consumerId = (req: Request) => Number(req.user.consumer_id);
const permissions = (req: Request): string[] => req.user.permissions ?? [];
const actor = (req: Request) => ({
  userId: Number(req.user.id) || null,
  ip: req.ip ?? null,
  permissions: permissions(req),
  canPublish: permissions(req).includes(GroupPermission.onlineStorePublish),
});

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store/products')
export class StoreProductsController {
  constructor(private readonly products: StoreProductsService) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get()
  list(@Query() query: ListStoreProductsDto, @Req() req: Request) {
    return this.products.list(consumerId(req), query);
  }

  @HasPermissions([GroupPermission.onlineStorePublish])
  @Post('publish')
  publish(@Body() dto: PublishProductsDto, @Req() req: Request) {
    return this.products.publish(consumerId(req), dto.product_ids, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStorePublish])
  @Post('unpublish')
  unpublish(@Body() dto: PublishProductsDto, @Req() req: Request) {
    return this.products.unpublish(
      consumerId(req),
      dto.product_ids,
      actor(req),
    );
  }

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get(':productId')
  detail(
    @Param('productId', ParseIntPipe) productId: number,
    @Req() req: Request,
  ) {
    return this.products.detail(consumerId(req), productId);
  }

  @HasPermissions([GroupPermission.onlineStoreProductsEdit])
  @Put(':productId')
  save(
    @Param('productId', ParseIntPipe) productId: number,
    @Body() dto: SaveStoreProductDto,
    @Req() req: Request,
  ) {
    return this.products.save(consumerId(req), productId, dto, actor(req));
  }
}

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store/collections')
export class StoreCollectionsController {
  constructor(private readonly collections: StoreCollectionsService) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get()
  list(@Req() req: Request) {
    return this.collections.list(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStoreProductsEdit])
  @Put('categories/:categoryId')
  category(
    @Param('categoryId', ParseIntPipe) id: number,
    @Body() dto: UpdateCollectionDto,
    @Req() req: Request,
  ) {
    return this.collections.update(
      consumerId(req),
      'category',
      id,
      dto,
      actor(req),
    );
  }

  @HasPermissions([GroupPermission.onlineStoreProductsEdit])
  @Put('tags/:tagId')
  tag(
    @Param('tagId', ParseIntPipe) id: number,
    @Body() dto: UpdateCollectionDto,
    @Req() req: Request,
  ) {
    return this.collections.update(consumerId(req), 'tag', id, dto, actor(req));
  }
}

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store')
export class StoreSiteController {
  constructor(
    private readonly site: StoreSiteService,
    private readonly media: StoreMediaService,
  ) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('site')
  get(@Req() req: Request) {
    return this.site.get(consumerId(req));
  }

  /** Which parts may change depends on the permission (storefront or SEO), so the service checks it */
  @HasPermissions([GroupPermission.onlineStoreView])
  @Put('site')
  save(@Body() dto: SaveSiteDto, @Req() req: Request) {
    return this.site.save(consumerId(req), dto, actor(req));
  }

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get('versions')
  versions(@Req() req: Request) {
    return this.site.versions(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStorePublish])
  @Post('versions/:versionId/restore')
  restore(
    @Param('versionId', ParseIntPipe) versionId: number,
    @Req() req: Request,
  ) {
    return this.site.restore(consumerId(req), versionId, actor(req));
  }

  /** Any of the editing permissions is enough, so the service checks it */
  @HasPermissions([GroupPermission.onlineStoreView])
  @Post('media')
  register(@Body() dto: RegisterStoreMediaDto, @Req() req: Request) {
    return this.media.register(consumerId(req), dto, actor(req));
  }
}
