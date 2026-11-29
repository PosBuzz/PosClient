import { Module } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { ConfigModule } from '../config/config.module';
import { EmailModule } from '../email/email.module';
import { EmailService } from '../email/email.service';
import { OutboxModule } from '../outbox/outbox.module';
import { OutboxRetentionService } from '../outbox/outbox-retention.service';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { WORKER_PROCESSORS, buildProcessors } from './processors';
import { WorkerRuntimeService } from './worker-runtime.service';

/**
 * Root module of the worker process (src/worker.ts). It has no controllers and no HTTP listener, and it is the only
 * place queue processors are registered. AppModule never imports it, so the API process cannot run jobs.
 */
@Module({
  imports: [ConfigModule, PrismaModule, QueueModule, OutboxModule, EmailModule],
  providers: [
    {
      provide: WORKER_PROCESSORS,
      inject: [ConfigService, OutboxRetentionService, EmailService],
      useFactory: (
        config: ConfigService,
        retention: OutboxRetentionService,
        email: EmailService,
      ) =>
        buildProcessors({
          noop: config.workerNoopProcessors,
          retention,
          email: email.isConfigured() ? email : undefined,
        }),
    },
    WorkerRuntimeService,
  ],
  exports: [WorkerRuntimeService],
})
export class WorkerModule {}
