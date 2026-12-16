import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { text } from 'express';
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
import { StoreKnownHostController } from './store-known-host.controller';
import { StorePublicService } from './store-public.service';
import { StoreBlockedPhonesController } from './store-blocked-phones.controller';
import { StoreBlockedPhonesService } from './store-blocked-phones.service';
import { StoreOrdersController } from './store-orders.controller';
import { StoreOrdersService } from './store-orders.service';
import { TurnstileService } from './turnstile.service';
import { StoreQuoteService } from './store-quote.service';
import { StoreRateLimitGuard } from './store-rate-limit.guard';
import { BkashSnsService, SnsHttp } from './payments/bkash-sns.service';
import { StoreRateLimiter } from './store-rate-limiter';
import { CampaignReportService } from './tracking/campaign-report.service';
import { ConversionModule } from './tracking/conversion.module';
import { TrackingSettingsService } from './tracking/tracking-settings.service';
import { StoreTrackingController } from './tracking/tracking.controllers';
import { StoreService } from './store.service';
import { OrderMessagesController } from './order-messages/order-messages.controller';
import { OrderMessagesCoreModule } from './order-messages/order-messages-core.module';
import { ConfigService } from '../config/config.service';
import {
  CLOUDFLARE_HOSTNAMES,
  CloudflareHostnamesPort,
} from './domains/cloudflare-hostnames';
import { HttpCloudflareHostnames } from './domains/cloudflare-hostnames.http';
import { InMemoryCloudflareHostnames } from './domains/cloudflare-hostnames.mock';
import {
  StoreDomainsAdminController,
  StoreDomainsController,
  StoreSeoController,
} from './domains/store-domains.controllers';
import { StoreDomainPollTimer } from './domains/store-domain-poll.timer';
import { StoreDomainSyncService } from './domains/store-domain-sync.service';
import { StoreDomainsService } from './domains/store-domains.service';
import { StoreSeoService } from './store-seo.service';
import { StorefrontRevalidateInterceptor } from './storefront-revalidate.interceptor';
import { StorefrontRevalidateService } from './storefront-revalidate.service';

/** Chooses the Cloudflare adapter from CF_HOSTNAMES_PROVIDER; `none` yields null and adding a domain says it is not available */
export function cloudflareHostnamesFor(
  config: ConfigService,
): CloudflareHostnamesPort | null {
  switch (config.cloudflareHostnamesProvider) {
    case 'cloudflare':
      return config.cloudflareApiToken && config.cloudflareZoneId
        ? new HttpCloudflareHostnames({
            token: config.cloudflareApiToken,
            zoneId: config.cloudflareZoneId,
          })
        : null;
    case 'mock':
      return new InMemoryCloudflareHostnames();
    case 'none':
      return null;
  }
}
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
    ConversionModule,
    OrderMessagesCoreModule,
  ],
  controllers: [
    StoreController,
    StoreProductsController,
    StoreCollectionsController,
    StoreSiteController,
    StorePublicController,
    StoreKnownHostController,
    StoreCatalogController,
    StoreOrdersController,
    StoreBlockedPhonesController,
    PaymentSettingsController,
    PaymentsPublicController,
    PaymentIpnController,
    StoreDomainsController,
    StoreSeoController,
    StoreDomainsAdminController,
    StoreTrackingController,
    OrderMessagesController,
  ],
  providers: [
    TrackingSettingsService,
    CampaignReportService,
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
    StoreDomainsService,
    StoreDomainSyncService,
    StoreDomainPollTimer,
    StoreSeoService,
    StorefrontRevalidateService,
    StorefrontRevalidateInterceptor,
    {
      provide: CLOUDFLARE_HOSTNAMES,
      inject: [ConfigService],
      useFactory: cloudflareHostnamesFor,
    },
    SnsHttp,
    BkashSnsService,
    StoreSignatureGuard,
    StoreRateLimitGuard,
    { provide: StoreRateLimiter, useFactory: () => new StoreRateLimiter() },
  ],
  exports: [StoreService, StorePublicService, StoreDomainsService],
})
export class StoreModule implements NestModule {
  /** bKash's notices (Amazon SNS) arrive as `text/plain`, which no parser reads by default; only that address reads text */
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(text({ type: 'text/*', limit: '32kb' })).forRoutes({
      path: 'public/pay/bkash/:token/ipn',
      method: RequestMethod.POST,
    });
  }
}
