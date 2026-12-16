import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AdminPermission } from 'src/auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from 'src/auth/guards/admin.auth.guard';
import { PermissionsGuard } from 'src/auth/guards/permissions.guard';
import { HasPermissions } from 'src/decorators/hasPermissions.decorator';
import {
  PaymentActor,
  PaymentGatewaysService,
} from '../../../store/payments/payment-gateways.service';
import {
  SaveCredentialsDto,
  UpdateGatewayDto,
} from '../../../store/payments/payments.dto';

const supportActor = (req: Request): PaymentActor => {
  const admin = req.user as unknown as { id: number; name: string };
  return {
    ip: req.ip ?? null,
    support: { adminId: Number(admin.id), name: String(admin.name) },
  };
};

/**
 * PosBuzz support sets up a shop's payment gateway for it (PLAN 13.4). It works only while the owner has an open support
 * session for the shop (a few hours at most), changes only this shop's Payments settings, shows the same hints the owner
 * sees (never a saved secret), and every action is audited as "by PosBuzz support (name)".
 */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.modify_consumers])
@Controller('admin/consumers/:id/store/payments')
export class ConsumerStorePaymentsController {
  constructor(private readonly gateways: PaymentGatewaysService) {}

  @Get()
  async overview(@Param('id', ParseIntPipe) id: number) {
    await this.gateways.assertSupportSession(id);
    return this.gateways.overview(id);
  }

  @Put('gateways/:gateway/credentials')
  async saveCredentials(
    @Param('id', ParseIntPipe) id: number,
    @Param('gateway') gateway: string,
    @Body() dto: SaveCredentialsDto,
    @Req() req: Request,
  ) {
    await this.gateways.assertSupportSession(id);
    return this.gateways.saveCredentials(id, gateway, dto, supportActor(req));
  }

  @Post('gateways/:gateway/test')
  @HttpCode(200)
  async test(
    @Param('id', ParseIntPipe) id: number,
    @Param('gateway') gateway: string,
    @Req() req: Request,
  ) {
    await this.gateways.assertSupportSession(id);
    return this.gateways.test(id, gateway, supportActor(req));
  }

  @Patch('gateways/:gateway')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Param('gateway') gateway: string,
    @Body() dto: UpdateGatewayDto,
    @Req() req: Request,
  ) {
    await this.gateways.assertSupportSession(id);
    return this.gateways.update(id, gateway, dto, supportActor(req));
  }
}
