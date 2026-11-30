import {
  Body,
  Controller,
  Get,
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
import { analyzeContent } from './sms-compliance';
import { SmsCreditService } from './sms-credit.service';
import { SmsPricingService } from './sms-pricing.service';
import { routeFor } from './sms-routes';
import { QuoteDto, SetLowBalanceDto, StatementQueryDto } from './sms.dto';

const consumerId = (req: Request) => Number(req.user.consumer_id);

/**
 * The shop's SMS credit: balance, statement, prices and a cost preview (PLAN section 22.5). The screens come with Step 3c.
 * Every route needs the plan feature `messaging.sms` and its own messaging permission.
 */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.messagingSms)
@Controller('consumer/messaging/sms')
export class SmsController {
  constructor(
    private readonly credit: SmsCreditService,
    private readonly pricing: SmsPricingService,
  ) {}

  @HasPermissions([GroupPermission.messagingView])
  @Get('balance')
  balance(@Req() req: Request) {
    return this.credit.balance(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingView])
  @Get('prices')
  prices(@Req() req: Request) {
    return this.pricing.priceTable(consumerId(req));
  }

  /** Segments and cost of a text before sending it */
  @HasPermissions([GroupPermission.messagingView])
  @Post('quote')
  async quote(@Body() dto: QuoteDto, @Req() req: Request) {
    const type = dto.type ?? 'P';
    const quote = await this.pricing.quote(
      consumerId(req),
      routeFor(dto.masked ?? false, type),
      dto.body,
    );
    // Advice for the editor (PLAN 22.4): promotional text should be Bangla
    return {
      ...quote,
      warnings: type === 'P' ? analyzeContent(dto.body) : [],
    };
  }

  @HasPermissions([GroupPermission.messagingBilling])
  @Get('statement')
  statement(@Query() query: StatementQueryDto, @Req() req: Request) {
    return this.credit.statement(consumerId(req), {
      before: query.before === undefined ? undefined : BigInt(query.before),
      take: query.take,
    });
  }

  @HasPermissions([GroupPermission.messagingSettings])
  @Patch('settings')
  settings(@Body() dto: SetLowBalanceDto, @Req() req: Request) {
    return this.credit.setLowBalanceThreshold(
      consumerId(req),
      dto.low_balance_threshold_poisha,
    );
  }
}
