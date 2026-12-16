import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Captured messages are kept this many days (D-140); older rows are deleted as new ones are written */
export const CAPTURE_RETENTION_DAYS = 30;
/** The sweep for old rows runs at most this often in one process */
export const CAPTURE_PRUNE_EVERY_MS = 60 * 60_000;

export interface CapturedMessageInput {
  channel: 'SMS' | 'EMAIL';
  recipient: string;
  subject?: string | null;
  bodyText: string;
  bodyHtml?: string | null;
  fromAddress?: string | null;
  replyTo?: string | null;
  kind?: string | null;
  stream?: string | null;
  consumerId?: number | null;
  providerMessageId?: string | null;
  smsSegments?: number | null;
  smsEncoding?: string | null;
  headers?: Record<string, string> | null;
}

/**
 * Where the staging capture providers (D-140) write what they would have sent. It also deletes rows older than
 * `CAPTURE_RETENTION_DAYS`, at most once an hour per process, so no scheduled job (and no worker) is needed for the retention.
 */
export class CapturedMessageStore {
  private lastPruneAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  async record(
    input: CapturedMessageInput,
    now: Date = new Date(),
  ): Promise<void> {
    await this.prisma.capturedMessage.create({
      data: {
        channel: input.channel,
        recipient: input.recipient,
        subject: input.subject ?? null,
        body_text: input.bodyText,
        body_html: input.bodyHtml ?? null,
        from_address: input.fromAddress ?? null,
        reply_to: input.replyTo ?? null,
        kind: input.kind ?? null,
        stream: input.stream ?? null,
        consumer_id: input.consumerId ?? null,
        provider_message_id: input.providerMessageId ?? null,
        sms_segments: input.smsSegments ?? null,
        sms_encoding: input.smsEncoding ?? null,
        headers: input.headers ?? Prisma.JsonNull,
      },
    });
    await this.pruneIfDue(now);
  }

  /** Deletes rows older than the retention; returns how many (0 when the hour has not passed since the last sweep) */
  async pruneIfDue(now: Date): Promise<number> {
    if (now.getTime() - this.lastPruneAt < CAPTURE_PRUNE_EVERY_MS) return 0;
    this.lastPruneAt = now.getTime();
    const cutoff = new Date(
      now.getTime() - CAPTURE_RETENTION_DAYS * 24 * 60 * 60_000,
    );
    const { count } = await this.prisma.capturedMessage.deleteMany({
      where: { created_at: { lt: cutoff } },
    });
    return count;
  }
}
