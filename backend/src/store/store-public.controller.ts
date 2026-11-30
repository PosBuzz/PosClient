import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { normalizeHost } from './store-host';
import { SignedStoreHost, StoreSignatureGuard } from './store-signature.guard';
import { StorePublicService } from './store-public.service';

/**
 * The storefront's server-side calls (PLAN 4.4). No browser calls these: every request carries the signed host, and the
 * shop is always found from that host, never from an id the caller sends. Outside the CSRF check with the rest of
 * `/api/v1/public`; the signature is the credential.
 */
@UseGuards(StoreSignatureGuard)
@Controller('public/store')
export class StorePublicController {
  constructor(private readonly store: StorePublicService) {}

  /** `GET /public/store/resolve?host=` : shop id, primary host, status and published version; 404 for an unknown host */
  @Get('resolve')
  resolve(@Query('host') host: string, @SignedStoreHost() signedHost: string) {
    // The host in the query is the one that was signed, so a signature for one shop cannot read another
    if (normalizeHost(host) !== signedHost) {
      throw new BadRequestException('The host does not match the signed host.');
    }
    return this.store.resolve(signedHost);
  }

  /** Public settings of the shop behind the signed host */
  @Get('config')
  config(@SignedStoreHost() signedHost: string) {
    return this.store.config(signedHost);
  }
}
