import { forwardRef, Module } from '@nestjs/common';
import { ReceiptModule } from '../consumer/receipt-pdf/receipt.module';
import { SalesModule } from '../consumer/sales/sales.module';
import { PrismaModule } from '../prisma/prisma.module';
import { InvoiceController } from './invoice.controller';
import { InvoiceCoreModule } from './invoice-core.module';
import {
  InvoicePageController,
  InvoicePublicApiController,
} from './invoice-public.controller';
import { InvoicePublicService } from './invoice-public.service';

/** The HTTP side of the digital invoice: the shop's settings and resend routes, and the public page, JSON and PDF (the worker imports InvoiceCoreModule only) */
@Module({
  imports: [
    PrismaModule,
    InvoiceCoreModule,
    forwardRef(() => SalesModule),
    forwardRef(() => ReceiptModule),
  ],
  controllers: [
    InvoiceController,
    InvoicePageController,
    InvoicePublicApiController,
  ],
  providers: [InvoicePublicService],
})
export class InvoiceModule {}
