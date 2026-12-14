import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { CAPTURE_RETENTION_DAYS } from './captured-message.store';

export const CAPTURE_OFF_MESSAGE =
  'Capture is off here: messages are not being kept. It is for the staging server only.';

export interface CapturedListQuery {
  channel?: 'SMS' | 'EMAIL';
  q?: string;
  page: number;
  limit: number;
}

type Row = Prisma.CapturedMessageGetPayload<object>;

/** What the super-admin "Message preview" page reads (D-140): the messages the staging capture providers kept */
@Injectable()
export class CaptureAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Capture is on when either provider is `capture` (staging only; the config refuses it anywhere else) */
  status() {
    return {
      enabled: this.enabled(),
      sms_provider: this.config.smsProvider,
      email_provider: this.config.emailProvider,
      retention_days: CAPTURE_RETENTION_DAYS,
    };
  }

  async list(query: CapturedListQuery) {
    const status = this.status();
    if (!status.enabled) {
      return {
        ...status,
        items: [],
        total: 0,
        page: query.page,
        limit: query.limit,
      };
    }
    const q = query.q?.trim();
    const where: Prisma.CapturedMessageWhereInput = {
      ...(query.channel ? { channel: query.channel } : {}),
      ...(q
        ? {
            OR: [
              { recipient: { contains: q, mode: 'insensitive' } },
              { subject: { contains: q, mode: 'insensitive' } },
              { body_text: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.capturedMessage.count({ where }),
      this.prisma.capturedMessage.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
    const extras = await this.extras(rows);
    return {
      ...status,
      items: rows.map((row) => this.summary(row, extras)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async detail(id: string) {
    if (!this.enabled()) {
      throw new NotFoundException(CAPTURE_OFF_MESSAGE);
    }
    const row = await this.prisma.capturedMessage.findUnique({
      where: { id: BigInt(id) },
    });
    if (!row) {
      throw new NotFoundException('That message is not there any more.');
    }
    const extras = await this.extras([row]);
    return {
      ...this.summary(row, extras),
      body_text: row.body_text,
      body_html: row.body_html,
      reply_to: row.reply_to,
      stream: row.stream,
      headers: (row.headers as Record<string, string> | null) ?? null,
    };
  }

  private enabled(): boolean {
    return (
      this.config.smsProvider === 'capture' ||
      this.config.emailProvider === 'capture'
    );
  }

  /** The shop's name for each row, and for SMS what the shop was charged (the send log row has the tracking id) */
  private async extras(rows: Row[]) {
    const trackingIds = rows
      .filter((r) => r.channel === 'SMS' && r.provider_message_id)
      .map((r) => r.provider_message_id as string);
    const logs = trackingIds.length
      ? await this.prisma.smsMessage.findMany({
          where: { tracking_id: { in: trackingIds } },
          select: {
            tracking_id: true,
            consumer_id: true,
            charged_poisha: true,
            purpose: true,
          },
        })
      : [];
    const logByTracking = new Map(logs.map((l) => [l.tracking_id, l]));
    const consumerIds = [
      ...new Set([
        ...rows.map((r) => r.consumer_id),
        ...logs.map((l) => l.consumer_id),
      ]),
    ].filter((id): id is number => id !== null);
    const consumers = consumerIds.length
      ? await this.prisma.consumer.findMany({
          where: { id: { in: consumerIds } },
          select: { id: true, company_name: true },
        })
      : [];
    return {
      logByTracking,
      nameById: new Map(consumers.map((c) => [c.id, c.company_name])),
    };
  }

  private summary(row: Row, extras: Awaited<ReturnType<typeof this.extras>>) {
    const log = row.provider_message_id
      ? extras.logByTracking.get(row.provider_message_id)
      : undefined;
    const consumerId = row.consumer_id ?? log?.consumer_id ?? null;
    return {
      id: String(row.id),
      channel: row.channel as 'SMS' | 'EMAIL',
      created_at: row.created_at.toISOString(),
      recipient: row.recipient,
      subject: row.subject,
      preview: row.body_text.replace(/\s+/g, ' ').trim().slice(0, 140),
      from_address: row.from_address,
      kind: row.kind,
      purpose: log?.purpose ?? null,
      consumer_id: consumerId,
      consumer_name:
        consumerId === null ? null : (extras.nameById.get(consumerId) ?? null),
      sms_segments: row.sms_segments,
      sms_encoding: row.sms_encoding,
      length: row.channel === 'SMS' ? [...row.body_text].length : null,
      charged_poisha: log?.charged_poisha ?? null,
    };
  }
}
