import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SmsRoute } from '@prisma/client';
import { Request } from 'express';
import { AdminPermission } from '../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../auth/guards/admin.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { SmsControlsService } from './sms-controls.service';
import { SmsCreditService } from './sms-credit.service';
import { SmsFreeCreditService, dhakaMonth } from './sms-free-credit.service';
import { SmsPricingService } from './sms-pricing.service';
import {
  CreditDto,
  FreeCreditRunDto,
  PlatformControlDto,
  SetPriceDto,
  ShopControlDto,
  StatementQueryDto,
} from './sms.dto';
import { SmsService } from './sms.service';

const adminId = (req: Request) => Number((req.user as { id: number }).id);
const route = () => new ParseEnumPipe(SmsRoute);

/** Super-admin SMS: the price table, crediting shops, kill switches and the audit trail (PLAN section 22.5). Permission `messaging`. */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.messaging])
@Controller('admin/messaging')
export class SmsAdminController {
  constructor(
    private readonly pricing: SmsPricingService,
    private readonly credit: SmsCreditService,
    private readonly freeCredit: SmsFreeCreditService,
    private readonly controls: SmsControlsService,
    private readonly sms: SmsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('prices')
  prices() {
    return this.pricing.priceTable();
  }

  @Put('prices/:route')
  setPrice(
    @Param('route', route()) smsRoute: SmsRoute,
    @Body() dto: SetPriceDto,
    @Req() req: Request,
  ) {
    return this.pricing.setPrice(
      smsRoute,
      dto.price_poisha,
      dto.platform_fee_poisha,
      adminId(req),
    );
  }

  @Get('shops/:consumerId/prices')
  shopPrices(@Param('consumerId', ParseIntPipe) consumerId: number) {
    return this.pricing.priceTable(consumerId);
  }

  @Put('shops/:consumerId/prices/:route')
  setShopPrice(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Param('route', route()) smsRoute: SmsRoute,
    @Body() dto: SetPriceDto,
    @Req() req: Request,
  ) {
    return this.pricing.setOverride(
      consumerId,
      smsRoute,
      dto.price_poisha,
      dto.platform_fee_poisha,
      adminId(req),
    );
  }

  @Delete('shops/:consumerId/prices/:route')
  clearShopPrice(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Param('route', route()) smsRoute: SmsRoute,
    @Req() req: Request,
  ) {
    return this.pricing.clearOverride(consumerId, smsRoute, adminId(req));
  }

  @Get('shops/:consumerId/balance')
  balance(@Param('consumerId', ParseIntPipe) consumerId: number) {
    return this.credit.balance(consumerId);
  }

  @Get('shops/:consumerId/statement')
  statement(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Query() query: StatementQueryDto,
  ) {
    return this.credit.statement(consumerId, {
      before: query.before === undefined ? undefined : BigInt(query.before),
      take: query.take,
    });
  }

  /** Add credit after an offline payment, or adjust (the audit trail records who did it and why) */
  @Post('shops/:consumerId/credits')
  async addCredit(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Body() dto: CreditDto,
    @Req() req: Request,
  ) {
    const { entry, replayed } = await this.credit.credit({
      consumerId,
      amountPoisha: dto.amount_poisha,
      kind: dto.kind,
      reference: dto.reference,
      note: dto.note,
      actorAdminId: adminId(req),
      idempotencyKey: dto.idempotency_key
        ? `admin:${consumerId}:${dto.idempotency_key}`
        : undefined,
    });
    return {
      replayed,
      entry: {
        id: String(entry.id),
        kind: entry.kind,
        deltaPoisha: entry.delta_poisha,
        balanceAfterPoisha: entry.balance_after_poisha,
      },
    };
  }

  /** Grants this month's (or a given month's) free credit to every shop whose plan includes it; safe to run twice */
  @Post('free-credit/run')
  runFreeCredit(@Body() dto: FreeCreditRunDto) {
    return this.freeCredit.grantForAllShops(
      dto.month ?? dhakaMonth(new Date()),
    );
  }

  @Get('controls')
  async getControls() {
    return this.controls.platform();
  }

  @Patch('controls')
  setPlatform(@Body() dto: PlatformControlDto, @Req() req: Request) {
    return this.controls.setPlatform(
      {
        promotionalPaused: dto.promotional_paused,
        transactionalPaused: dto.transactional_paused,
        reason: dto.reason,
      },
      adminId(req),
    );
  }

  @Get('shops/:consumerId/control')
  shopControl(@Param('consumerId', ParseIntPipe) consumerId: number) {
    return this.controls.shop(consumerId);
  }

  @Patch('shops/:consumerId/control')
  setShopControl(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Body() dto: ShopControlDto,
    @Req() req: Request,
  ) {
    return this.controls.setShop(
      consumerId,
      dto.paused,
      dto.reason ?? null,
      adminId(req),
    );
  }

  /** What we hold at MiMSMS (null with no provider); the hourly monitor of PLAN section 20.5 reads the same call */
  @Get('provider-balance')
  async providerBalance() {
    const balance = await this.sms.providerBalance();
    return { configured: balance !== null, balance };
  }

  @Get('audit')
  async audit(@Query('consumerId') consumerId?: string) {
    const rows = await this.prisma.smsAdminAudit.findMany({
      where: consumerId ? { consumer_id: Number(consumerId) } : {},
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map((row) => ({ ...row, id: String(row.id) }));
  }
}
