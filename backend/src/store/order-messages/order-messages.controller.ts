import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from '../../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { FeatureGuard } from '../../common/features/feature.guard';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { GroupPermission } from '../../common/features/permission-catalog';
import { RequireFeature } from '../../common/features/require-feature.decorator';
import { HasPermissions } from '../../decorators/hasPermissions.decorator';
import { OrderMessageSettingsService } from './order-message-settings.service';
import { UpdateOrderMessagesDto } from './order-message.dto';

export const SMS_SWITCH_DENIED =
  'You need the Order SMS switches permission to change the SMS messages.';
export const EMAIL_SWITCH_DENIED =
  'You need the Order email switches permission to change the email messages.';

/**
 * The automatic order messages of the website (D-111). Anyone who can see the Online Store sees the switches; the SMS ones
 * and the email ones each need their own permission, because SMS costs credit and email goes out in the shop's name.
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@Controller('consumer/store/order-messages')
export class OrderMessagesController {
  constructor(private readonly settings: OrderMessageSettingsService) {}

  @HasPermissions([GroupPermission.onlineStoreView])
  @Get()
  view(@Req() req: Request) {
    return this.settings.view(Number(req.user.consumer_id));
  }

  @HasPermissions([GroupPermission.onlineStoreView])
  @Patch()
  update(@Body() dto: UpdateOrderMessagesDto, @Req() req: Request) {
    const permissions = req.user.permissions ?? [];
    const touchesSms = dto.cod_sms !== undefined || dto.paid_sms !== undefined;
    const touchesEmail =
      dto.cod_email !== undefined || dto.paid_email !== undefined;
    if (
      touchesSms &&
      !permissions.includes(GroupPermission.onlineStoreMessagesSms)
    ) {
      throw new ForbiddenException(SMS_SWITCH_DENIED);
    }
    if (
      touchesEmail &&
      !permissions.includes(GroupPermission.onlineStoreMessagesEmail)
    ) {
      throw new ForbiddenException(EMAIL_SWITCH_DENIED);
    }
    return this.settings.update(
      Number(req.user.consumer_id),
      Number(req.user.id) || null,
      dto,
    );
  }
}
