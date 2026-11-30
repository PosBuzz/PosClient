import { Module } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { OutboxWriterModule } from '../outbox/outbox-writer.module';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { InMemorySmsProvider } from './providers/in-memory-sms.provider';
import { MimsmsSmsProvider } from './providers/mimsms-sms.provider';
import { SmsControlsService } from './sms-controls.service';
import { SmsCreditService } from './sms-credit.service';
import { SmsFreeCreditService } from './sms-free-credit.service';
import { SmsPricingService } from './sms-pricing.service';
import { SmsService } from './sms.service';
import { SMS_PROVIDER, SmsProvider } from './sms.types';

/** Chooses the provider from SMS_PROVIDER. `none` yields `null`, and SmsService then sends nothing and charges nothing. */
export function createSmsProvider(config: ConfigService): SmsProvider | null {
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
      inject: [ConfigService],
      useFactory: createSmsProvider,
    },
    SmsPricingService,
    SmsCreditService,
    SmsControlsService,
    SmsFreeCreditService,
    SmsService,
  ],
  exports: [
    SmsService,
    SmsCreditService,
    SmsPricingService,
    SmsControlsService,
    SmsFreeCreditService,
  ],
})
export class SmsCoreModule {}
