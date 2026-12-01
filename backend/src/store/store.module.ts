import { Module } from '@nestjs/common';
import { SalesModule } from '../consumer/sales/sales.module';
import { OutboxWriterModule } from '../outbox/outbox-writer.module';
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
import { StoreBlockedPhonesController } from './store-blocked-phones.controller';
import { StoreBlockedPhonesService } from './store-blocked-phones.service';
import { StoreOrdersController } from './store-orders.controller';
import { StoreOrdersService } from './store-orders.service';
import { TurnstileService } from './turnstile.service';
import { StoreQuoteService } from './store-quote.service';
import { StoreRateLimitGuard } from './store-rate-limit.guard';
import { StoreRateLimiter } from './store-rate-limiter';
import { StoreService } from './store.service';
import { StoreSignatureGuard } from './store-signature.guard';
import { PaymentsModule } from './payments/payments.module';
import {
  PaymentIpnController,
  PaymentSettingsController,
  PaymentsPublicController,
} from './payments/payments.controllers';

/** The Online Store's backend (docs/online-store/PLAN.md, Step 5). The worker does not need it yet. */
@Module({
  imports: [
    PrismaModule,
    PromotionsModule,
    SalesModule,
    OutboxWriterModule,
    PaymentsModule,
  ],
  controllers: [
    StoreController,
    StoreProductsController,
    StoreCollectionsController,
    StoreSiteController,
    StorePublicController,
    StoreCatalogController,
    StoreOrdersController,
    StoreBlockedPhonesController,
    PaymentSettingsController,
    PaymentsPublicController,
    PaymentIpnController,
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
    StoreOrdersService,
    StoreBlockedPhonesService,
    TurnstileService,
    StoreSignatureGuard,
    StoreRateLimitGuard,
    { provide: StoreRateLimiter, useFactory: () => new StoreRateLimiter() },
  ],
  exports: [StoreService, StorePublicService],
})
export class StoreModule {}
