import { Module } from '@nestjs/common';
import { OutboxWriterModule } from '../../outbox/outbox-writer.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { ConversionQueueService } from './conversion-queue.service';
import { ConversionSenderService } from './conversion-sender.service';

/**
 * The server side of conversion tracking: queueing a Purchase inside the caller's transaction (orders, payments) and
 * sending it (the worker). It depends only on the global features and config modules, like the payments module.
 */
@Module({
  imports: [PrismaModule, OutboxWriterModule],
  providers: [ConversionQueueService, ConversionSenderService],
  exports: [ConversionQueueService, ConversionSenderService],
})
export class ConversionModule {}
