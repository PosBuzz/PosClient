import { ReceiptModule } from '../../consumer/receipt-pdf/receipt.module';
import { Module } from '@nestjs/common';
import { PaymentsModule } from '../../store/payments/payments.module';
import { ConsumerStorePaymentsController } from './controllers/consumer-store-payments.controller';
import { ConsumerController } from './controllers/consumer.controller';
import { ConsumerService } from './services/consumer.service';
import { ConsumerPurgeService } from './services/consumer-purge.service';
import { ConsumerDataImportService } from './services/consumer-data-import.service';
import { ConsumerFeatureService } from './services/consumer-feature.service';

@Module({
  imports: [ReceiptModule, PaymentsModule],
  controllers: [ConsumerController, ConsumerStorePaymentsController],
  providers: [
    ConsumerService,
    ConsumerPurgeService,
    ConsumerDataImportService,
    ConsumerFeatureService,
  ],
})
export class ConsumerModule {}
