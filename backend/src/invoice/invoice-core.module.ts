import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SmsCoreModule } from '../sms/sms-core.module';
import { InvoiceDispatchService } from './invoice-dispatch.service';
import { InvoiceSettingsService } from './invoice-settings.service';

/** Settings and sending of the digital invoice: what both the API (settings screen, resend) and the worker (the outbox events) need */
@Module({
  imports: [PrismaModule, SmsCoreModule, EmailModule],
  providers: [InvoiceSettingsService, InvoiceDispatchService],
  exports: [InvoiceSettingsService, InvoiceDispatchService],
})
export class InvoiceCoreModule {}
