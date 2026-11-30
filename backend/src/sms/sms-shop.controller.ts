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
import { ClientAuthGuard } from '../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { FeatureGuard } from '../common/features/feature.guard';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { GroupPermission } from '../common/features/permission-catalog';
import { RequireFeature } from '../common/features/require-feature.decorator';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { SmsComplianceService } from './sms-compliance.service';
import {
  ComplianceSettingsDto,
  MessageLogQueryDto,
  OptOutDto,
  OptOutListQueryDto,
  StatsQueryDto,
  SubmitMaskingDto,
} from './sms-compliance.dto';
import { SmsLogService } from './sms-log.service';
import { SmsMaskingService } from './sms-masking.service';
import { SmsSenderService } from './sms-sender.service';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const userId = (req: Request) => {
  const id = Number((req.user as { id?: number }).id);
  return Number.isInteger(id) ? id : null;
};
const day = (value: string | undefined) =>
  value ? new Date(value) : undefined;

/**
 * The shop side of Step 3b (PLAN section 22.5): its sender IDs and masking requests, opt-out list, promotional limit, and the
 * searchable message log. The screens and the send endpoint come with Step 3c.
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.messagingSms)
@Controller('consumer/messaging/sms')
export class SmsShopController {
  constructor(
    private readonly senders: SmsSenderService,
    private readonly masking: SmsMaskingService,
    private readonly compliance: SmsComplianceService,
    private readonly log: SmsLogService,
  ) {}

  @HasPermissions([GroupPermission.messagingView])
  @Get('sender-ids')
  senderIds(@Req() req: Request) {
    return this.senders.listForShop(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('masking-requests')
  maskingRequests(@Req() req: Request) {
    return this.masking.listForShop(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('masking-requests/:id')
  maskingRequest(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.masking.getForShop(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Post('masking-requests')
  submitMasking(@Body() dto: SubmitMaskingDto, @Req() req: Request) {
    return this.masking.submit(consumerId(req), userId(req), {
      brandName: dto.brand_name,
      note: dto.note,
      documents: dto.documents,
    });
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Post('masking-requests/:id/cancel')
  cancelMasking(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.masking.cancel(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('opt-outs')
  optOuts(@Query() query: OptOutListQueryDto, @Req() req: Request) {
    return this.compliance.listOptOuts(consumerId(req), query);
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Post('opt-outs')
  addOptOut(@Body() dto: OptOutDto, @Req() req: Request) {
    return this.compliance.optOut(consumerId(req), dto.phone, 'MANUAL');
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Delete('opt-outs/:phone')
  async removeOptOut(@Param('phone') phone: string, @Req() req: Request) {
    await this.compliance.removeOptOut(consumerId(req), phone);
    return { removed: true };
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('compliance-settings')
  complianceSettings(@Req() req: Request) {
    return this.compliance.settings(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Patch('compliance-settings')
  updateComplianceSettings(
    @Body() dto: ComplianceSettingsDto,
    @Req() req: Request,
  ) {
    return this.compliance.updateSettings(consumerId(req), {
      promoCapPerWeek: dto.promo_cap_per_week,
      optOutFooter: dto.opt_out_footer,
    });
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('messages')
  messages(@Query() query: MessageLogQueryDto, @Req() req: Request) {
    return this.log.list(consumerId(req), {
      to: query.to,
      status: query.status,
      delivery: query.delivery,
      type: query.type,
      purpose: query.purpose,
      from: day(query.from),
      until: day(query.until),
      before: query.before === undefined ? undefined : BigInt(query.before),
      take: query.take,
    });
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('messages/:id')
  message(@Param('id') id: string, @Req() req: Request) {
    return this.log.get(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('stats')
  stats(@Query() query: StatsQueryDto, @Req() req: Request) {
    return this.log.stats(consumerId(req), query.from, query.to);
  }
}
