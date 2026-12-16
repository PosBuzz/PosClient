import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { isIP } from 'node:net';
import { validationExceptionFactory } from '../common/errors/validation-exception.factory';
import { NO_STORE, StoreCache } from './store-cache.interceptor';
import { OrderRequestDto, TrackQueryDto } from './store-orders.dto';
import { StoreOrdersService } from './store-orders.service';
import {
  hitLimit,
  StoreRate,
  StoreRateLimitGuard,
  visitorAddress,
} from './store-rate-limit.guard';
import { StoreRateLimiter } from './store-rate-limiter';
import { SignedStoreHost, StoreSignatureGuard } from './store-signature.guard';
import { originOf } from './payments/origin';

/** Per visitor address and per shop, then per phone number (a phone is also limited whoever sends it) */
export const ORDER_RATE = { name: 'order', perVisitor: 10, perShop: 300 };
export const ORDER_PHONE_PER_MINUTE = 5;
export const TRACK_RATE = { name: 'track', perVisitor: 20, perShop: 600 };
export const TRACK_PHONE_PER_MINUTE = 10;

/** Orders accept exactly their documented fields: a price, total or order number sent by a browser is refused */
const strictBody = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationExceptionFactory,
});

/**
 * The shopper as an ad platform needs them: only what the storefront itself said about its visitor. Without the forwarded
 * address the connection is the storefront's own, which must not be reported as the visitor.
 */
function visitorOf(request: Request) {
  const forwarded = request.get('x-forwarded-for')
    ? visitorAddress(request)
    : '';
  return {
    ip: isIP(forwarded) ? forwarded : null,
    userAgent: request.get('x-visitor-user-agent')?.slice(0, 500) || null,
  };
}

/** Placing and following a web order (docs/online-store/storefront-api.md 4.10 and 4.11) */
@UseGuards(StoreSignatureGuard, StoreRateLimitGuard)
@Controller('public/store/orders')
export class StoreOrdersController {
  constructor(
    private readonly orders: StoreOrdersService,
    private readonly limiter: StoreRateLimiter,
  ) {}

  @Post()
  @StoreRate(ORDER_RATE)
  @StoreCache(NO_STORE)
  async place(
    @Body(strictBody) body: OrderRequestDto,
    @SignedStoreHost() host: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const phone = this.orders.nationalPhone(body.customer.phone);
    hitLimit(
      this.limiter,
      response,
      `order:phone:${host}:${phone}`,
      ORDER_PHONE_PER_MINUTE,
    );
    const result = await this.orders.place(
      host,
      body,
      visitorAddress(request),
      originOf(request, host),
      visitorOf(request),
    );
    response.status(result.created ? 201 : 200);
    return result.body;
  }

  @Get('track')
  @HttpCode(200)
  @StoreRate(TRACK_RATE)
  @StoreCache(NO_STORE)
  track(
    @Query(strictBody) query: TrackQueryDto,
    @SignedStoreHost() host: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    hitLimit(
      this.limiter,
      response,
      `track:phone:${host}:${query.phone.replace(/\D/g, '').slice(-10)}`,
      TRACK_PHONE_PER_MINUTE,
    );
    return this.orders.track(host, query.order, query.phone);
  }
}
