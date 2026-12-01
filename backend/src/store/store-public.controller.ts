import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SITE_CACHE, StoreCache } from './store-cache.interceptor';
import { normalizeHost } from './store-host';
import { SignedStoreHost, StoreSignatureGuard } from './store-signature.guard';
import { StorePublicService } from './store-public.service';
import { StoreRate, StoreRateLimitGuard } from './store-rate-limit.guard';

export const SITE_RATE = { name: 'site', perShop: 3000 };

/**
 * The storefront's server-side calls (PLAN 4.4). No browser calls these: every request carries the signed host, and the
 * shop is always found from that host, never from an id the caller sends. Outside the CSRF check with the rest of
 * `/api/v1/public`; the signature is the credential.
 */
@UseGuards(StoreSignatureGuard, StoreRateLimitGuard)
@Controller('public/store')
export class StorePublicController {
  constructor(private readonly store: StorePublicService) {}

  /** `GET /public/store/resolve?host=` : shop id, primary host, status and published version; 404 for an unknown host */
  @Get('resolve')
  @StoreRate(SITE_RATE)
  @StoreCache(SITE_CACHE)
  resolve(
    @Query('host') host: string,
    @SignedStoreHost() signedHost: string,
    @Query('preview') preview?: string,
  ) {
    // The host in the query is the one that was signed, so a signature for one shop cannot read another
    if (normalizeHost(host) !== signedHost) {
      throw new BadRequestException('The host does not match the signed host.');
    }
    return this.store.site(signedHost, preview);
  }

  /** Public settings of the shop behind the signed host */
  @Get('config')
  @StoreRate(SITE_RATE)
  @StoreCache(SITE_CACHE)
  config(@SignedStoreHost() signedHost: string) {
    return this.store.config(signedHost);
  }
}
