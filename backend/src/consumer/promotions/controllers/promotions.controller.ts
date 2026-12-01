import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ConsumerPermission } from '../../../auth/enums/consumerPermissions.enum';
import { ClientAuthGuard } from '../../../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../../auth/guards/permissions.guard';
import { HasPermissions } from '../../../decorators/hasPermissions.decorator';
import { CreatePromotionDto } from '../dto/create-promotion.dto';
import { PromotionSalesFiltersDto } from '../dto/promotion-sales-filters.dto';
import { UpdatePromotionDto } from '../dto/update-promotion.dto';
import { FeatureService } from '../../../common/features/feature.service';
import { FEATURE_KEYS } from '../../../common/features/feature-keys';
import { GroupPermission } from '../../../common/features/permission-catalog';
import {
  PromotionsService,
  WebOfferGuard,
} from '../services/promotions.service';

@UseGuards(ClientAuthGuard, PermissionsGuard)
@HasPermissions([ConsumerPermission.sales])
@Controller('consumer/promotions')
export class PromotionsController {
  constructor(
    private readonly promotionsService: PromotionsService,
    private readonly features: FeatureService,
  ) {}

  /** A person of a shop with the Online Store who lacks "Web offers" may not touch a promotion that applies on the website */
  private async webGuard(req: Request): Promise<WebOfferGuard> {
    const storeOn = await this.features.has(
      req.user.consumer_id!,
      FEATURE_KEYS.onlineStore,
    );
    return {
      enforce:
        storeOn &&
        !req.user.permissions?.includes(GroupPermission.onlineStoreOffers),
    };
  }

  @HasPermissions([GroupPermission.promotionsManage])
  @Post()
  async create(@Body() dto: CreatePromotionDto, @Req() req: Request) {
    return this.promotionsService.create(
      dto,
      req.user.consumer_id!,
      req.user.id,
      await this.webGuard(req),
    );
  }

  /** The pickers of Messaging (campaign, automation, promo code): names only */
  @HasPermissions([GroupPermission.campaignsView])
  @Get('choices')
  async choices(@Req() req: Request) {
    return this.promotionsService.choices(req.user.consumer_id!);
  }

  @HasPermissions([GroupPermission.promotionsManage])
  @Get('options')
  async getOptions(@Req() req: Request) {
    return this.promotionsService.getOptions(req.user.consumer_id!);
  }

  @Get('active/list')
  async getActive(@Query('branch_id') branchId?: string, @Req() req?: Request) {
    const parsedBranchId = branchId ? parseInt(branchId, 10) : undefined;
    return this.promotionsService.findActive(
      req!.user.consumer_id!,
      parsedBranchId,
    );
  }

  @HasPermissions([GroupPermission.promotionsView])
  @Get()
  async findAll(@Req() req: Request) {
    return this.promotionsService.findAll(req.user.consumer_id!);
  }

  @HasPermissions([GroupPermission.promotionsView])
  @Get(':id/sales')
  async getPromotionSales(
    @Param('id', ParseIntPipe) id: number,
    @Query() filters: PromotionSalesFiltersDto,
    @Req() req: Request,
  ) {
    return this.promotionsService.getPromotionSales(
      id,
      filters,
      req.user.consumer_id!,
    );
  }

  @HasPermissions([GroupPermission.promotionsView])
  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.promotionsService.findOne(id, req.user.consumer_id!);
  }

  @HasPermissions([GroupPermission.promotionsManage])
  @Patch(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePromotionDto,
    @Req() req: Request,
  ) {
    return this.promotionsService.update(
      id,
      dto,
      req.user.consumer_id!,
      await this.webGuard(req),
    );
  }

  @HasPermissions([GroupPermission.promotionsManage])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.promotionsService.remove(
      id,
      req.user.consumer_id!,
      await this.webGuard(req),
    );
  }
}
