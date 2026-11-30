import { Module } from '@nestjs/common';
import { PromotionsModule } from '../consumer/promotions/promotions.module';
import { PrismaModule } from '../prisma/prisma.module';
import { StoreCatalogController } from './store-catalog.controller';
import { StoreCatalogService } from './store-catalog.service';
import { StoreController } from './store.controller';
import {
  StoreCollectionsController,
  StoreProductsController,
  StoreSiteController,
} from './store-manage.controllers';
import { StoreCollectionsService } from './store-collections.service';
import { StoreMediaService } from './store-media.service';
import { StoreProductsService } from './store-products.service';
import { StoreSiteService } from './store-site.service';
import { StorePublicController } from './store-public.controller';
import { StorePublicService } from './store-public.service';
import { StoreQuoteService } from './store-quote.service';
import { StoreRateLimitGuard } from './store-rate-limit.guard';
import { StoreRateLimiter } from './store-rate-limiter';
import { StoreService } from './store.service';
import { StoreSignatureGuard } from './store-signature.guard';

/** The Online Store's backend (docs/online-store/PLAN.md, Step 5). The worker does not need it yet. */
@Module({
  imports: [PrismaModule, PromotionsModule],
  controllers: [
    StoreController,
    StoreProductsController,
    StoreCollectionsController,
    StoreSiteController,
    StorePublicController,
    StoreCatalogController,
  ],
  providers: [
    StoreService,
    StoreProductsService,
    StoreCollectionsService,
    StoreMediaService,
    StoreSiteService,
    StorePublicService,
    StoreCatalogService,
    StoreQuoteService,
    StoreSignatureGuard,
    StoreRateLimitGuard,
    { provide: StoreRateLimiter, useFactory: () => new StoreRateLimiter() },
  ],
  exports: [StoreService, StorePublicService],
})
export class StoreModule {}
