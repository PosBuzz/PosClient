import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ClientAuthGuard } from '../../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { FeatureGuard } from '../../common/features/feature.guard';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { GroupPermission } from '../../common/features/permission-catalog';
import { RequireFeature } from '../../common/features/require-feature.decorator';
import { HasPermissions } from '../../decorators/hasPermissions.decorator';
import { StoreCatalogService } from '../store-catalog.service';
import { NO_STORE, StoreCache } from '../store-cache.interceptor';
import {
  hitLimit,
  StoreRate,
  StoreRateLimitGuard,
  visitorAddress,
} from '../store-rate-limit.guard';
import { StoreRateLimiter } from '../store-rate-limiter';
import { StorefrontRevalidateInterceptor } from '../storefront-revalidate.interceptor';
import { SignedStoreHost, StoreSignatureGuard } from '../store-signature.guard';
import { BkashSnsService, parseSns, transactionOf } from './bkash-sns.service';
import {
  PaymentGatewaysService,
  PaymentActor,
} from './payment-gateways.service';
import { paymentAccessOf, shapeSummaryFor } from './payment-access';
import { PaymentOrdersService } from './payment-orders.service';
import { PaymentPipelineService } from './payment-pipeline.service';
import { PaymentRefundService } from './payment-refund.service';
import {
  PaymentReturnDto,
  RefundDto,
  SaveCredentialsDto,
  StartPaymentDto,
  SupportAccessDto,
  UpdateGatewayDto,
  UpdateManualDto,
  VerifyManualDto,
} from './payments.dto';
import { ValidationPipe } from '@nestjs/common';
import { validationExceptionFactory } from '../../common/errors/validation-exception.factory';
import { StoreOrdersService } from '../store-orders.service';
import { originOf } from './origin';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const actor = (req: Request): PaymentActor => ({
  userId: Number(req.user.id) || null,
  ip: req.ip ?? null,
});

const MANUAL = { bkash: 'MANUAL_BKASH', nagad: 'MANUAL_NAGAD' } as const;
/** Staff "Check again" a minute: per attempt and per shop */
export const STAFF_CHECK_PER_ATTEMPT = 5;
export const STAFF_CHECK_PER_SHOP = 30;

/** Payments settings and the payment side of web orders, for the shop's staff (PLAN 13.4). Plan-gated and permission-checked on every call. */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.onlineStore)
@UseInterceptors(StorefrontRevalidateInterceptor)
@Controller('consumer/store/payments')
export class PaymentSettingsController {
  constructor(
    private readonly gateways: PaymentGatewaysService,
    private readonly orders: PaymentOrdersService,
    private readonly refunds: PaymentRefundService,
    private readonly limiter: StoreRateLimiter,
  ) {}

  @HasPermissions([GroupPermission.onlineStorePaymentsView])
  @Get()
  overview(@Req() req: Request) {
    return this.gateways.overview(consumerId(req));
  }

  @HasPermissions([GroupPermission.onlineStorePayments])
  @Patch('gateways/:gateway')
  update(
    @Param('gateway') gateway: string,
    @Body() dto: UpdateGatewayDto,
    @Req() req: Request,
  ) {
    return this.gateways.update(consumerId(req), gateway, dto, actor(req));
  }

  /** Saving or replacing keys needs its own permission (PLAN 13.4 item 2) */
  @HasPermissions([
    GroupPermission.onlineStorePayments,
    GroupPermission.onlineStoreSecrets,
  ])
  @Put('gateways/:gateway/credentials')
  saveCredentials(
    @Param('gateway') gateway: string,
    @Body() dto: SaveCredentialsDto,
    @Req() req: Request,
  ) {
    return this.gateways.saveCredentials(
      consumerId(req),
      gateway,
      dto,
      actor(req),
    );
  }

  @HasPermissions([GroupPermission.onlineStorePayments])
  @Post('gateways/:gateway/test')
  @HttpCode(200)
  test(@Param('gateway') gateway: string, @Req() req: Request) {
    return this.gateways.test(consumerId(req), gateway, actor(req));
  }

  @HasPermissions([
    GroupPermission.onlineStorePayments,
    GroupPermission.onlineStoreSecrets,
  ])
  @Post('gateways/:gateway/rotate-webhook')
  @HttpCode(200)
  rotate(@Param('gateway') gateway: string, @Req() req: Request) {
    return this.gateways.rotateWebhookToken(
      consumerId(req),
      gateway,
      actor(req),
    );
  }

  @HasPermissions([GroupPermission.onlineStorePayments])
  @Patch('manual/:method')
  manual(
    @Param('method') method: string,
    @Body() dto: UpdateManualDto,
    @Req() req: Request,
  ) {
    const kind = MANUAL[method as keyof typeof MANUAL];
    if (!kind) {
      throw new BadRequestException('That payment method does not exist.');
    }
    return this.gateways.updateManual(consumerId(req), kind, dto, actor(req));
  }

  @HasPermissions([
    GroupPermission.onlineStorePayments,
    GroupPermission.onlineStoreSecrets,
  ])
  @Post('support-access')
  @HttpCode(200)
  allowSupport(@Body() dto: SupportAccessDto, @Req() req: Request) {
    return this.gateways.grantSupportAccess(
      consumerId(req),
      dto.hours,
      actor(req),
    );
  }

  @HasPermissions([
    GroupPermission.onlineStorePayments,
    GroupPermission.onlineStoreSecrets,
  ])
  @Delete('support-access')
  stopSupport(@Req() req: Request) {
    return this.gateways.revokeSupportAccess(consumerId(req), actor(req));
  }

  @HasPermissions([GroupPermission.onlineStorePaymentsView])
  @Get('orders/:saleId')
  async order(
    @Param('saleId', ParseIntPipe) saleId: number,
    @Req() req: Request,
  ) {
    return shapeSummaryFor(
      await this.orders.summary(consumerId(req), saleId),
      paymentAccessOf(req.user.permissions),
    );
  }

  @HasPermissions([
    GroupPermission.onlineStoreOrders,
    GroupPermission.onlineStorePaymentsView,
  ])
  @Post('orders/:saleId/verify-manual')
  @HttpCode(200)
  async verifyManual(
    @Param('saleId', ParseIntPipe) saleId: number,
    @Body() dto: VerifyManualDto,
    @Req() req: Request,
  ) {
    return shapeSummaryFor(
      await this.orders.verifyManual(
        consumerId(req),
        saleId,
        dto.amount,
        actor(req),
      ),
      paymentAccessOf(req.user.permissions),
    );
  }

  /** Ask the gateway again about one payment of an order (D-102); limited, so a button cannot hammer a gateway */
  @HasPermissions([
    GroupPermission.onlineStoreOrders,
    GroupPermission.onlineStorePaymentsView,
  ])
  @Post('orders/:saleId/attempts/:attemptId/check')
  @HttpCode(200)
  async checkAgain(
    @Param('saleId', ParseIntPipe) saleId: number,
    @Param('attemptId') attemptId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const shop = consumerId(req);
    hitLimit(this.limiter, res, `pay-check:shop:${shop}`, STAFF_CHECK_PER_SHOP);
    hitLimit(
      this.limiter,
      res,
      `pay-check:attempt:${shop}:${attemptId.slice(0, 40)}`,
      STAFF_CHECK_PER_ATTEMPT,
    );
    return shapeSummaryFor(
      await this.orders.checkAgain(shop, saleId, attemptId, actor(req)),
      paymentAccessOf(req.user.permissions),
    );
  }

  /** Money taken online that is not on the books (a cancelled order, a duplicate): refund it without a return */
  @HasPermissions([GroupPermission.onlineStorePaymentsRefund])
  @Post('orders/:saleId/refund')
  @HttpCode(200)
  async refund(
    @Param('saleId', ParseIntPipe) saleId: number,
    @Body() dto: RefundDto,
    @Req() req: Request,
  ) {
    const refundable = await this.refunds.refundableFor(
      consumerId(req),
      saleId,
    );
    if (!refundable?.unrecorded) {
      throw new BadRequestException(
        'Refund this through Returns, so the sale and the refund stay together.',
      );
    }
    return this.refunds.refundOrder({
      consumerId: consumerId(req),
      saleId,
      amount: dto.amount,
      actor: actor(req),
    });
  }

  @HasPermissions([GroupPermission.onlineStorePaymentsRefund])
  @Post('refunds/:id/retry')
  @HttpCode(200)
  retry(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.refunds.retry(consumerId(req), id, actor(req));
  }
}

const strictBody = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationExceptionFactory,
});

export const PAY_START_RATE = {
  name: 'pay-start',
  perVisitor: 10,
  perShop: 300,
};
export const PAY_RETURN_RATE = {
  name: 'pay-return',
  perVisitor: 30,
  perShop: 600,
};
/** Per IPN token and per source address, a minute (gateways retry, but never this fast) */
export const IPN_PER_TOKEN = 120;
export const IPN_PER_IP = 300;

/** What the storefront asks for while a customer pays: start (or retry) a payment, and settle a return from the gateway */
@UseGuards(StoreSignatureGuard, StoreRateLimitGuard)
@Controller('public/store/payments')
export class PaymentsPublicController {
  constructor(
    private readonly catalog: StoreCatalogService,
    private readonly pipeline: PaymentPipelineService,
    private readonly orders: StoreOrdersService,
  ) {}

  @Post('start')
  @HttpCode(200)
  @StoreRate(PAY_START_RATE)
  @StoreCache(NO_STORE)
  async start(
    @Body(strictBody) body: StartPaymentDto,
    @SignedStoreHost() host: string,
    @Req() request: Request,
  ) {
    return this.orders.startPaymentFor(host, body, originOf(request, host));
  }

  @Post('return')
  @HttpCode(200)
  @StoreRate(PAY_RETURN_RATE)
  @StoreCache(NO_STORE)
  async returned(
    @Body(strictBody) body: PaymentReturnDto,
    @SignedStoreHost() host: string,
  ) {
    const shop = await this.catalog.liveShop(host);
    // Only plain short strings are read from what the browser carried back
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(body.params).slice(0, 40)) {
      if (typeof value === 'string' && key.length <= 40) {
        params[key] = value.slice(0, 300);
      }
    }
    return this.pipeline.handleReturn(
      shop.consumerId,
      body.gateway,
      body.attempt,
      params,
    );
  }
}

/**
 * The IPN / webhook (PLAN 13.4): `/public/pay/<gateway>/<webhookToken>/ipn` on the API's own domain. The token names the
 * shop; nothing in the body is believed (the pipeline asks the gateway). Always answers a plain 200 so a gateway does not
 * hammer us; an unknown token is a 404.
 */
@Controller('public/pay/:gateway/:token/ipn')
export class PaymentIpnController {
  constructor(
    private readonly pipeline: PaymentPipelineService,
    private readonly limiter: StoreRateLimiter,
    private readonly sns: BkashSnsService,
  ) {}

  @Post()
  @HttpCode(200)
  post(
    @Param('gateway') gateway: string,
    @Param('token') token: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // ShurjoPay's example posts the order id in the address (`?order_id=`); a posted field wins over the same one there
    const fields =
      gateway === 'bkash'
        ? body
        : { ...query, ...(body as Record<string, unknown>) };
    return this.receive(gateway, token, fields, req, res);
  }

  @Get()
  @HttpCode(200)
  get(
    @Param('gateway') gateway: string,
    @Param('token') token: string,
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.receive(gateway, token, query, req, res);
  }

  private async receive(
    gateway: string,
    token: string,
    params: unknown,
    req: Request,
    res: Response,
  ) {
    hitLimit(
      this.limiter,
      res,
      `ipn:token:${token.slice(0, 64)}`,
      IPN_PER_TOKEN,
    );
    hitLimit(this.limiter, res, `ipn:ip:${visitorAddress(req)}`, IPN_PER_IP);
    if (gateway === 'bkash') return this.bkashNotice(token, params, req);
    const flat: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      (params ?? {}) as Record<string, unknown>,
    ).slice(0, 80)) {
      if (typeof value === 'string' || typeof value === 'number') {
        flat[key.slice(0, 60)] = String(value).slice(0, 500);
      }
    }
    const known = await this.pipeline.handleIpn(
      gateway,
      token,
      flat,
      req.ip ?? null,
    );
    if (!known) throw new NotFoundException('Unknown payment endpoint.');
    return 'OK';
  }

  /**
   * bKash's notices are Amazon SNS messages. The address token is checked first, then Amazon's signature; only then is the
   * subscription confirmed or the named payment looked up and asked about (never believed).
   */
  private async bkashNotice(token: string, body: unknown, req: Request) {
    const shop = await this.pipeline.noticeShop('bkash', token);
    if (!shop) throw new NotFoundException('Unknown payment endpoint.');
    const envelope = parseSns(body);
    if (!envelope) {
      throw new BadRequestException(
        'This address only takes bKash payment notifications.',
      );
    }
    if (!(await this.sns.verify(envelope))) {
      throw new ForbiddenException('The notification signature is not valid.');
    }
    const ip = req.ip ?? null;
    if (envelope.Type === 'Notification') {
      await this.pipeline.handleIpn(
        'bkash',
        token,
        transactionOf(envelope) ?? {},
        ip,
      );
      return 'OK';
    }
    const confirmed =
      envelope.Type === 'SubscriptionConfirmation' &&
      (await this.sns.confirm(envelope));
    await this.pipeline.logNotice(shop.row.consumer_id, shop.adapter, ip, {
      type: envelope.Type,
      topic: envelope.TopicArn.slice(0, 200),
      confirmed,
    });
    // Amazon sends a confirmation again after an error answer
    if (envelope.Type === 'SubscriptionConfirmation' && !confirmed) {
      throw new ServiceUnavailableException(
        'The subscription could not be confirmed.',
      );
    }
    return 'OK';
  }
}
