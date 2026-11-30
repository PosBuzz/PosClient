import { forwardRef, Module } from '@nestjs/common';
import { OutboxWriterModule } from '../../outbox/outbox-writer.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { ReceiptModule } from '../receipt-pdf/receipt.module';
import { RewardsModule } from '../rewards/rewards.module';
import { SalesController } from './controllers/sales.controller';
import { OnlineOrderStockService } from './online-order-stock.service';
import { SalesService } from './services/sales.service';
import { BusinessReportPdfService } from './services/business-report-pdf.service';

@Module({
  imports: [
    OutboxWriterModule,
    RewardsModule,
    PromotionsModule,
    forwardRef(() => ReceiptModule),
  ],
  controllers: [SalesController],
  providers: [SalesService, BusinessReportPdfService, OnlineOrderStockService],
  exports: [SalesService, OnlineOrderStockService],
})
export class SalesModule {}
