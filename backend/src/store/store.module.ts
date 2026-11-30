import { Module } from '@nestjs/common';
import { PromotionsModule } from '../consumer/promotions/promotions.module';
import { PrismaModule } from '../prisma/prisma.module';
import { StoreCatalogController } from './store-catalog.controller';
import { StoreCatalogService } from './store-catalog.service';
import { StoreController } from './store.controller';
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
  controllers: [StoreController, StorePublicController, StoreCatalogController],
  providers: [
    StoreService,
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
