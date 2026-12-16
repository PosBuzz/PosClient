import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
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
import { ResendInvoiceDto, UpdateInvoiceSettingsDto } from './invoice.dto';
import { InvoiceDispatchService } from './invoice-dispatch.service';
import { InvoiceSettingsService } from './invoice-settings.service';

const consumerId = (req: Request) => Number(req.user.consumer_id);

/**
 * The shop side of the digital invoice (PLAN section 24): the settings screen and "Resend invoice" on a sale. Works for a shop
 * with SMS or email messaging.
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.messagingSms, FEATURE_KEYS.messagingEmail)
@Controller('consumer/messaging/invoice')
export class InvoiceController {
  constructor(
    private readonly settings: InvoiceSettingsService,
    private readonly dispatch: InvoiceDispatchService,
  ) {}

  @HasPermissions([GroupPermission.messagingView])
  @Get('settings')
  getSettings(@Req() req: Request) {
    return this.settings.view(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Patch('settings')
  updateSettings(@Body() dto: UpdateInvoiceSettingsDto, @Req() req: Request) {
    return this.settings.update(consumerId(req), dto);
  }

  /**
   * Sends the sale's invoice again. A person chose to, so the "off" settings (shop switch, branch, walk-in) do not apply;
   * a missing phone or email, an opt-out and a zero balance still do. The answer says what happened per channel.
   */
  @HasPermissions([GroupPermission.messagingSend])
  @Post('sales/:saleId/send')
  resend(
    @Param('saleId', ParseIntPipe) saleId: number,
    @Body() dto: ResendInvoiceDto,
    @Req() req: Request,
  ) {
    return this.dispatch.resend(consumerId(req), saleId, dto.idempotency_key);
  }
}
