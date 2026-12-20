import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { validationExceptionFactory } from '../common/errors/validation-exception.factory';
import { CATALOG_CACHE, NO_STORE, StoreCache } from './store-cache.interceptor';
import { ProductListQueryDto, QuoteRequestDto } from './store-catalog.dto';
import { StoreCatalogService } from './store-catalog.service';
import { StoreQuoteService } from './store-quote.service';
import {
  hitLimit,
  StoreRate,
  StoreRateLimitGuard,
  visitorAddress,
} from './store-rate-limit.guard';
import { StoreRateLimiter } from './store-rate-limiter';
import { SignedStoreHost, StoreSignatureGuard } from './store-signature.guard';

/** Reads are cached by the storefront and carry no visitor, so they are limited per shop only */
export const CATALOG_RATE = { name: 'catalog', perShop: 3000 };
export const QUOTE_RATE = { name: 'quote', perVisitor: 30, perShop: 600 };
/** A quote that carries a promo code is a guess at a code: far fewer a minute for one visitor */
export const CODE_QUOTES_PER_MINUTE = 10;

/** The quote accepts exactly its documented fields: a price sent by a browser is refused, not ignored (PLAN 9) */
const strictBody = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationExceptionFactory,
});

/**
 * The public catalogue and quote (docs/online-store/storefront-api.md). Like the rest of `/public/store`, only the
 * storefront server calls these: the shop is the one behind the signed host and nothing in a path, query or body names one.
 */
@UseGuards(StoreSignatureGuard, StoreRateLimitGuard)
@Controller('public/store')
export class StoreCatalogController {
  constructor(
    private readonly catalog: StoreCatalogService,
    private readonly quotes: StoreQuoteService,
    private readonly limiter: StoreRateLimiter,
  ) {}

  @Get('categories')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  categories(@SignedStoreHost() host: string) {
    return this.catalog.categories(host);
  }

  @Get('tags')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  tags(@SignedStoreHost() host: string) {
    return this.catalog.tags(host);
  }

  @Get('products')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  products(
    @Query() query: ProductListQueryDto,
    @SignedStoreHost() host: string,
  ) {
    return this.catalog.list(host, query);
  }

  @Get('products/:slug')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  product(@Param('slug') slug: string, @SignedStoreHost() host: string) {
    return this.catalog.detail(host, slug);
  }

  @Get('sitemap-data')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  sitemap(@SignedStoreHost() host: string) {
    return this.catalog.sitemap(host);
  }

  @Get('slug-redirects/:entity/:slug')
  @StoreRate(CATALOG_RATE)
  @StoreCache(CATALOG_CACHE)
  redirect(
    @Param('entity') entity: string,
    @Param('slug') slug: string,
    @SignedStoreHost() host: string,
  ) {
    return this.catalog.redirect(host, entity, slug);
  }

  @Post('quote')
  @HttpCode(200)
  @StoreRate(QUOTE_RATE)
  @StoreCache(NO_STORE)
  quote(
    @Body(strictBody) body: QuoteRequestDto,
    @SignedStoreHost() host: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (body.promo_code?.trim()) {
      hitLimit(
        this.limiter,
        response,
        `quote-code:ip:${host}:${visitorAddress(request)}`,
        CODE_QUOTES_PER_MINUTE,
      );
    }
    return this.quotes.quote(host, body);
  }
}
