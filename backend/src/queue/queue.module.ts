import { Module } from '@nestjs/common';
import { QueueHealthService } from './queue-health.service';
import { QUEUE_FACTORY, QueueService, bullQueueFactory } from './queue.service';

/**
 * Producer side of the queues, shared by the API and the worker. It contains no processors: those are registered by
 * WorkerModule only, so an API process can add jobs but never runs them.
 */
@Module({
  providers: [
    { provide: QUEUE_FACTORY, useValue: bullQueueFactory },
    QueueService,
    QueueHealthService,
  ],
  exports: [QueueService, QueueHealthService],
})
export class QueueModule {}
