import { Module } from '@nestjs/common';
import { OutboxService } from './outbox.service';

/**
 * Only `OutboxService`, which writes rows inside a caller's transaction and needs nothing else. API modules that record
 * events (SMS credit alerts, later sales) import this; the relay and the retention job live in OutboxModule, which only
 * the worker imports.
 */
@Module({ providers: [OutboxService], exports: [OutboxService] })
export class OutboxWriterModule {}
