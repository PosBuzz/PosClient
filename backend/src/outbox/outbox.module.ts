import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { OutboxPublisher, QueueOutboxPublisher } from './outbox-publisher';
import { OutboxRelayService } from './outbox-relay.service';
import { OutboxRetentionService } from './outbox-retention.service';
import { OutboxService } from './outbox.service';

/**
 * `OutboxService` is all the API needs (it only writes rows). The relay and the retention job run in the worker:
 * only WorkerModule starts them.
 */
@Module({
  imports: [PrismaModule, QueueModule],
  providers: [
    OutboxService,
    OutboxRelayService,
    OutboxRetentionService,
    { provide: OutboxPublisher, useClass: QueueOutboxPublisher },
  ],
  exports: [
    OutboxService,
    OutboxRelayService,
    OutboxRetentionService,
    OutboxPublisher,
  ],
})
export class OutboxModule {}
