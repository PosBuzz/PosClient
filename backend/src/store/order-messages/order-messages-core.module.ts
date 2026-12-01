import { Module } from '@nestjs/common';
import { EmailModule } from '../../email/email.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { SmsCoreModule } from '../../sms/sms-core.module';
import { OrderMessageSettingsService } from './order-message-settings.service';
import { OrderMessageService } from './order-message.service';

/** The order messages: what both the API (the switches) and the worker (the outbox events) need */
@Module({
  imports: [PrismaModule, SmsCoreModule, EmailModule],
  providers: [OrderMessageSettingsService, OrderMessageService],
  exports: [OrderMessageSettingsService, OrderMessageService],
})
export class OrderMessagesCoreModule {}
