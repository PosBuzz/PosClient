import { forwardRef, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ReceiptModule } from '../receipt-pdf/receipt.module';
import { RewardsModule } from '../rewards/rewards.module';
import { OutboxWriterModule } from '../../outbox/outbox-writer.module';
import { ReturnController } from './controllers/return.controller';
import { ReturnService } from './services/return.service';
import { PaymentsModule } from '../../store/payments/payments.module';

@Module({
  imports: [
    PrismaModule,
    OutboxWriterModule,
    RewardsModule,
    PaymentsModule,
    forwardRef(() => ReceiptModule),
  ],
  controllers: [ReturnController],
  providers: [ReturnService],
  exports: [ReturnService],
})
export class ReturnsModule {}
