import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OUTBOX_RETENTION_DAYS } from './outbox-events';

const DELETE_CHUNK = 5000;
const DAY_MS = 24 * 3600 * 1000;

/** Deletes published events once they are old enough that nothing needs them (PLAN section 20.3: 7 days). */
@Injectable()
export class OutboxRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Deletes PUBLISHED rows published more than `OUTBOX_RETENTION_DAYS` before `now`, in chunks so one run never
   * holds a long lock. Pending, failed and recent rows are never touched. Returns how many rows it deleted.
   */
  async purgePublished(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - OUTBOX_RETENTION_DAYS * DAY_MS);
    let total = 0;
    for (;;) {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM outbox_events
        WHERE id IN (
          SELECT id FROM outbox_events
          WHERE status = 'PUBLISHED'::"OutboxStatus" AND published_at < ${cutoff}
          ORDER BY id
          LIMIT ${DELETE_CHUNK})`;
      total += deleted;
      if (deleted < DELETE_CHUNK) return total;
    }
  }
}
