import {
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Query,
} from '@nestjs/common';
import { STORE_NOT_FOUND, StorePublicService } from './store-public.service';

/**
 * The web server's question about a name that has no server block of its own (deploy/nginx/posbuzz-store.conf): "is this
 * a shop's own address that is Live?". Not signed, because nginx cannot sign: the answer is only whether a public website
 * exists on that name, which anyone can see by opening it, and the body is always empty. A Live address answers 204;
 * every other name (unknown, not Live yet, switched off, shop deleted, not a hostname at all) answers the same 404, so a
 * caller cannot tell the reasons apart.
 */
@Controller('public/store-host')
export class StoreKnownHostController {
  constructor(private readonly store: StorePublicService) {}

  @Get('known')
  @HttpCode(204)
  async known(@Query('host') host: string): Promise<void> {
    if (!(await this.store.isKnownCustomHost(host))) {
      throw new NotFoundException(STORE_NOT_FOUND);
    }
  }
}
