import { Module } from '@nestjs/common';
import { CapturedMessageStore } from '../capture/captured-message.store';
import { ConfigService } from '../config/config.service';
import { OutboxWriterModule } from '../outbox/outbox-writer.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { QueueModule } from '../queue/queue.module';
import { CaptureSmsProvider } from './providers/capture-sms.provider';
import { InMemorySmsProvider } from './providers/in-memory-sms.provider';
import { MimsmsSmsProvider } from './providers/mimsms-sms.provider';
import { SmsComplianceService } from './sms-compliance.service';
import { SmsControlsService } from './sms-controls.service';
import { SmsDeliveryService } from './sms-delivery.service';
import { SmsLogService } from './sms-log.service';
import { SmsMaskingService } from './sms-masking.service';
import { SmsMonitorService } from './sms-monitor.service';
import { SmsRateLimiter } from './sms-rate-limiter';
import { SmsSenderService } from './sms-sender.service';
import { SmsCreditService } from './sms-credit.service';
import { SmsFreeCreditService } from './sms-free-credit.service';
import { SmsPricingService } from './sms-pricing.service';
import { SmsService } from './sms.service';
import { SMS_PROVIDER, SmsProvider } from './sms.types';

/** Chooses the provider from SMS_PROVIDER. `none` yields `null`, and SmsService then sends nothing and charges nothing. `capture` is staging only (D-140). */
export function createSmsProvider(
  config: ConfigService,
  prisma: PrismaService,
): SmsProvider | null {
  switch (config.smsProvider) {
    case 'mimsms':
      return new MimsmsSmsProvider({
        baseUrl: config.mimsmsBaseUrl,
        userName: config.mimsmsUsername,
        apiKey: config.mimsmsApiKey,
        timeoutMs: config.mimsmsTimeoutMs,
      });
    case 'mock':
      return new InMemorySmsProvider();
    case 'capture':
      return new CaptureSmsProvider(new CapturedMessageStore(prisma));
    case 'none':
      return null;
  }
}

/** Everything but the HTTP routes: the API (via SmsModule) and the worker both import it */
@Module({
  imports: [PrismaModule, QueueModule, OutboxWriterModule],
  providers: [
    {
      provide: SMS_PROVIDER,
      inject: [ConfigService, PrismaService],
      useFactory: createSmsProvider,
    },
    SmsPricingService,
    SmsCreditService,
    SmsControlsService,
    SmsFreeCreditService,
    SmsSenderService,
    SmsComplianceService,
    SmsMaskingService,
    SmsDeliveryService,
    SmsLogService,
    SmsMonitorService,
    SmsRateLimiter,
    SmsService,
  ],
  exports: [
    SmsService,
    SmsCreditService,
    SmsPricingService,
    SmsControlsService,
    SmsFreeCreditService,
    SmsSenderService,
    SmsComplianceService,
    SmsMaskingService,
    SmsDeliveryService,
    SmsLogService,
    SmsMonitorService,
    SmsRateLimiter,
  ],
})
export class SmsCoreModule {}
