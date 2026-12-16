import { Module } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { ConfigModule } from '../config/config.module';
import { AutomationEngineService } from '../campaigns/automation-engine.service';
import { CampaignRunnerService } from '../campaigns/campaign-runner.service';
import { CampaignsCoreModule } from '../campaigns/campaigns-core.module';
import { EmailModule } from '../email/email.module';
import { EmailService } from '../email/email.service';
import { InvoiceCoreModule } from '../invoice/invoice-core.module';
import { InvoiceDispatchService } from '../invoice/invoice-dispatch.service';
import { OrderMessageService } from '../store/order-messages/order-message.service';
import { OrderMessagesCoreModule } from '../store/order-messages/order-messages-core.module';
import { OnlineOrderStockService } from '../consumer/sales/online-order-stock.service';
import { StoreDomainSyncService } from '../store/domains/store-domain-sync.service';
import { cloudflareHostnamesFor } from '../store/store.module';
import { CLOUDFLARE_HOSTNAMES } from '../store/domains/cloudflare-hostnames';
import { OutboxModule } from '../outbox/outbox.module';
import { OutboxWriterModule } from '../outbox/outbox-writer.module';
import { OutboxRetentionService } from '../outbox/outbox-retention.service';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { SmsCoreModule } from '../sms/sms-core.module';
import { SmsFreeCreditService } from '../sms/sms-free-credit.service';
import { SmsDeliveryService } from '../sms/sms-delivery.service';
import { SmsLogService } from '../sms/sms-log.service';
import { SmsMonitorService } from '../sms/sms-monitor.service';
import { SmsService } from '../sms/sms.service';
import { PaymentPipelineService } from '../store/payments/payment-pipeline.service';
import { PaymentRefundService } from '../store/payments/payment-refund.service';
import { PaymentsModule } from '../store/payments/payments.module';
import { ConversionModule } from '../store/tracking/conversion.module';
import { ConversionSenderService } from '../store/tracking/conversion-sender.service';
import { FeaturesModule } from '../common/features/features.module';
import { WORKER_PROCESSORS, buildProcessors } from './processors';
import { WorkerRuntimeService } from './worker-runtime.service';

/**
 * Root module of the worker process (src/worker.ts). It has no controllers and no HTTP listener, and it is the only
 * place queue processors are registered. AppModule never imports it, so the API process cannot run jobs.
 */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    QueueModule,
    OutboxModule,
    OutboxWriterModule,
    EmailModule,
    SmsCoreModule,
    InvoiceCoreModule,
    OrderMessagesCoreModule,
    CampaignsCoreModule,
    FeaturesModule,
    PaymentsModule,
    ConversionModule,
  ],
  providers: [
    OnlineOrderStockService,
    {
      provide: CLOUDFLARE_HOSTNAMES,
      inject: [ConfigService],
      useFactory: cloudflareHostnamesFor,
    },
    StoreDomainSyncService,
    {
      provide: WORKER_PROCESSORS,
      inject: [
        ConfigService,
        OutboxRetentionService,
        EmailService,
        SmsService,
        SmsFreeCreditService,
        SmsDeliveryService,
        SmsMonitorService,
        SmsLogService,
        InvoiceDispatchService,
        OrderMessageService,
        OnlineOrderStockService,
        CampaignRunnerService,
        AutomationEngineService,
        PaymentPipelineService,
        PaymentRefundService,
        StoreDomainSyncService,
        ConversionSenderService,
      ],
      useFactory: (
        config: ConfigService,
        retention: OutboxRetentionService,
        email: EmailService,
        sms: SmsService,
        freeCredit: SmsFreeCreditService,
        delivery: SmsDeliveryService,
        monitor: SmsMonitorService,
        log: SmsLogService,
        invoices: InvoiceDispatchService,
        orderMessages: OrderMessageService,
        onlineStock: OnlineOrderStockService,
        campaigns: CampaignRunnerService,
        automations: AutomationEngineService,
        payments: PaymentPipelineService,
        refunds: PaymentRefundService,
        domains: StoreDomainSyncService,
        conversions: ConversionSenderService,
      ) =>
        buildProcessors({
          noop: config.workerNoopProcessors,
          retention,
          onlineHolds: onlineStock,
          payments,
          refunds,
          conversions,
          // The in-memory mock lives in the API process, which polls it itself (StoreDomainPollTimer)
          domains: domains.pollsInWorker ? domains : undefined,
          email: email.isConfigured() ? email : undefined,
          sms: sms.isConfigured() ? sms : undefined,
          freeCredit: sms.isConfigured() ? freeCredit : undefined,
          invoices:
            sms.isConfigured() || email.isConfigured() ? invoices : undefined,
          orderMessages:
            sms.isConfigured() || email.isConfigured()
              ? orderMessages
              : undefined,
          campaigns: sms.isConfigured() ? campaigns : undefined,
          automations: sms.isConfigured() ? automations : undefined,
          smsOps: {
            delivery,
            monitor,
            log,
            retentionMonths: config.smsLogRetentionMonths,
          },
        }),
    },
    WorkerRuntimeService,
  ],
  exports: [WorkerRuntimeService],
})
export class WorkerModule {}
