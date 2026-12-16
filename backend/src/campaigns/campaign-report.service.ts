import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CampaignSettingsService } from './campaign-settings.service';

const COUNTED = Prisma.sql`s.deleted_at IS NULL AND s.sale_type = 'sale' AND (s.stock_mode = 'LEGACY_DEDUCTED' OR s.confirmed_at IS NOT NULL)`;

type Owner = 'campaign' | 'automation';

export interface MessageReport {
  /** People the message was made for */
  recipients: number;
  /** Handed to the provider (queued, sending or sent) */
  sent: number;
  delivered: number;
  /** Accepted by the operator but not delivered: charged all the same (PLAN 22.2) */
  sent_not_delivered: number;
  /** Refused before sending: not charged */
  failed: number;
  /** Held back: opted out, over the weekly limit, held for review, or no balance */
  held_back: number;
  cost_poisha: number;
  clicks: number;
  clickers: number;
  codes_made: number;
  codes_redeemed: number;
  sales_attributed: number;
  sales_attributed_amount: number;
  attribution_days: number;
  /** Email only (D-112): the provider's webhook said the address bounced / the person marked it as spam. 0 for SMS. */
  bounced: number;
  complained: number;
}

/**
 * Reports (PLAN 23.6): per campaign and per automation, read live from the log, the links and the sales. A sale is attributed
 * when the customer redeemed one of the campaign's single-use codes, or bought within N days (the shop's setting, default 7)
 * after their first click on its link.
 */
@Injectable()
export class CampaignReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: CampaignSettingsService,
  ) {}

  async campaign(consumerId: number, id: number): Promise<MessageReport> {
    const found = await this.prisma.campaign.findFirst({
      where: { id, consumer_id: consumerId },
      select: { id: true, channel: true },
    });
    if (!found) throw new NotFoundException('Campaign not found.');
    if (found.channel === 'EMAIL') return this.emailCampaign(consumerId, id);
    const messages = await this.prisma.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT r.status AS recipient_status, m.status AS message_status, m.delivery_status,
             COUNT(*)::int AS n, COALESCE(SUM(m.charged_poisha), 0)::int AS cost
        FROM campaign_recipients r LEFT JOIN sms_messages m ON m.id = r.sms_message_id
       WHERE r.campaign_id = ${id} AND r.consumer_id = ${consumerId}
       GROUP BY 1, 2, 3`);
    return this.build(consumerId, 'campaign', id, messages);
  }

  async automation(consumerId: number, id: number): Promise<MessageReport> {
    const found = await this.prisma.automation.findFirst({
      where: { id, consumer_id: consumerId },
      select: { id: true, channel: true },
    });
    if (!found) throw new NotFoundException('Automation not found.');
    if (found.channel === 'EMAIL') {
      // An email automation (D-132): each firing's mail result comes from the send log, like an email campaign
      const rows = await this.prisma.$queryRaw<
        { recipient_status: string; log_status: string | null; n: number }[]
      >(Prisma.sql`
        SELECT CASE WHEN o.status = 'DONE' THEN 'ACCEPTED' WHEN o.status = 'PENDING' THEN 'PENDING' ELSE 'SKIPPED' END AS recipient_status,
               COALESCE(l.status::text, CASE WHEN o.status = 'DONE' THEN 'QUEUED' END) AS log_status,
               COUNT(*)::int AS n
          FROM automation_occurrences o
          LEFT JOIN LATERAL (SELECT status FROM email_logs WHERE automation_occurrence_id = o.id ORDER BY id DESC LIMIT 1) l ON TRUE
         WHERE o.automation_id = ${id} AND o.consumer_id = ${consumerId}
         GROUP BY 1, 2`);
      return this.emailReport(consumerId, 'automation', id, rows);
    }
    const messages = await this.prisma.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT CASE WHEN o.status = 'DONE' THEN 'ACCEPTED' WHEN o.status = 'PENDING' THEN 'PENDING' ELSE 'SKIPPED' END AS recipient_status,
             m.status AS message_status, m.delivery_status,
             COUNT(*)::int AS n, COALESCE(SUM(m.charged_poisha), 0)::int AS cost
        FROM automation_occurrences o LEFT JOIN sms_messages m ON m.id = o.sms_message_id
       WHERE o.automation_id = ${id} AND o.consumer_id = ${consumerId}
       GROUP BY 1, 2, 3`);
    return this.build(consumerId, 'automation', id, messages);
  }

  /**
   * An email campaign (D-112): what happened to each mail comes from the send log the provider's webhook keeps up to date
   * (delivered, bounced, complained). Nothing is charged, so the cost is 0; links, codes and sales work as for SMS.
   */
  private async emailCampaign(
    consumerId: number,
    id: number,
  ): Promise<MessageReport> {
    const rows = await this.prisma.$queryRaw<
      { recipient_status: string; log_status: string | null; n: number }[]
    >(Prisma.sql`
      SELECT r.status AS recipient_status,
             COALESCE(l.status::text, CASE WHEN r.status = 'ACCEPTED' THEN 'QUEUED' END) AS log_status,
             COUNT(*)::int AS n
        FROM campaign_recipients r
        LEFT JOIN LATERAL (SELECT status FROM email_logs WHERE recipient_id = r.id ORDER BY id DESC LIMIT 1) l ON TRUE
       WHERE r.campaign_id = ${id} AND r.consumer_id = ${consumerId}
       GROUP BY 1, 2`);
    return this.emailReport(consumerId, 'campaign', id, rows);
  }

  private async emailReport(
    consumerId: number,
    kind: 'campaign' | 'automation',
    id: number,
    rows: { recipient_status: string; log_status: string | null; n: number }[],
  ): Promise<MessageReport> {
    const mapped: MessageRow[] = rows.map((row) => ({
      recipient_status: row.recipient_status,
      // QUEUED/SENT/DELIVERED/BOUNCED/COMPLAINED all mean the mail was handed on
      message_status: ['FAILED', 'SUPPRESSED'].includes(row.log_status ?? '')
        ? row.log_status
        : row.log_status
          ? 'SENT'
          : null,
      delivery_status:
        row.log_status === 'DELIVERED' || row.log_status === 'COMPLAINED'
          ? 'DELIVERED'
          : row.log_status === 'BOUNCED'
            ? 'UNDELIVERED'
            : null,
      n: row.n,
      cost: 0,
    }));
    const report = await this.build(consumerId, kind, id, mapped);
    const count = (status: string) =>
      rows
        .filter((row) => row.log_status === status)
        .reduce((total, row) => total + row.n, 0);
    return {
      ...report,
      // A mail the provider refused or an address we would not mail is held back, not a failure of the shop's
      held_back:
        report.held_back +
        rows
          .filter((row) => row.log_status === 'SUPPRESSED')
          .reduce((total, row) => total + row.n, 0),
      bounced: count('BOUNCED'),
      complained: count('COMPLAINED'),
    };
  }

  /** The last 30 days over all campaigns and automations of the shop, for the reports page */
  async summary(consumerId: number, now: Date = new Date()) {
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const [row] = await this.prisma.$queryRaw<
      { messages: number; cost: number; delivered: number }[]
    >(Prisma.sql`
      SELECT COUNT(*)::int AS messages, COALESCE(SUM(charged_poisha), 0)::int AS cost,
             COUNT(*) FILTER (WHERE delivery_status = 'DELIVERED')::int AS delivered
        FROM sms_messages
       WHERE consumer_id = ${consumerId} AND purpose IN ('campaign', 'automation') AND created_at >= ${since}`);
    const [clicks] = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM link_clicks WHERE consumer_id = ${consumerId} AND clicked_at >= ${since}`);
    const [redeemed] = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM promo_code_redemptions WHERE consumer_id = ${consumerId} AND redeemed_at >= ${since}`);
    return {
      since,
      messages: row.messages,
      delivered: row.delivered,
      cost_poisha: row.cost,
      clicks: clicks.n,
      codes_redeemed: redeemed.n,
    };
  }

  private async build(
    consumerId: number,
    owner: Owner,
    id: number,
    rows: MessageRow[],
  ): Promise<MessageReport> {
    const sum = (test: (row: MessageRow) => boolean) =>
      rows.filter(test).reduce((total, row) => total + row.n, 0);
    const days = (await this.settings.get(consumerId)).attribution_days;
    const column = Prisma.raw(
      owner === 'campaign' ? 'campaign_id' : 'automation_id',
    );
    const [links] = await this.prisma.$queryRaw<
      { clicks: number; clickers: number }[]
    >(Prisma.sql`
      SELECT COALESCE(SUM(click_count), 0)::int AS clicks, COUNT(*) FILTER (WHERE click_count > 0)::int AS clickers
        FROM short_links WHERE ${column} = ${id} AND kind = 'OFFER' AND consumer_id = ${consumerId}`);
    const [codes] = await this.prisma.$queryRaw<
      { made: number; redeemed: number }[]
    >(Prisma.sql`
      SELECT COUNT(*)::int AS made, COALESCE(SUM(redeemed_count), 0)::int AS redeemed
        FROM promo_codes WHERE ${column} = ${id} AND consumer_id = ${consumerId}`);
    const [sales] = await this.prisma.$queryRaw<
      { n: number; amount: Prisma.Decimal }[]
    >(Prisma.sql`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(t.total_amount), 0) AS amount FROM (
        SELECT s.id, s.total_amount
          FROM short_links l JOIN sales s ON s.customer_id = l.customer_id AND s.consumer_id = l.consumer_id
         WHERE l.${column} = ${id} AND l.consumer_id = ${consumerId} AND l.kind = 'OFFER' AND l.first_clicked_at IS NOT NULL
           AND s.sale_date >= l.first_clicked_at AND s.sale_date < l.first_clicked_at + make_interval(days => ${days}::int)
           AND ${COUNTED}
        UNION
        SELECT s.id, s.total_amount
          FROM promo_codes pc JOIN promo_code_redemptions pr ON pr.promo_code_id = pc.id JOIN sales s ON s.id = pr.sale_id
         WHERE pc.${column} = ${id} AND pc.consumer_id = ${consumerId} AND ${COUNTED}
      ) t`);
    const handed = (row: MessageRow) =>
      ['QUEUED', 'SENDING', 'SENT', 'UNKNOWN'].includes(
        row.message_status ?? '',
      );
    return {
      recipients: rows.reduce((total, row) => total + row.n, 0),
      sent: sum(handed),
      delivered: sum((row) => row.delivery_status === 'DELIVERED'),
      sent_not_delivered: sum((row) => row.delivery_status === 'UNDELIVERED'),
      failed: sum(
        (row) =>
          ['REJECTED', 'FAILED', 'BLOCKED'].includes(
            row.message_status ?? '',
          ) || ['FAILED', 'INVALID_NUMBER'].includes(row.recipient_status),
      ),
      held_back: sum(
        (row) =>
          ['OPTED_OUT', 'CAPPED', 'FLAGGED', 'NO_BALANCE'].includes(
            row.message_status ?? '',
          ) ||
          ['OPTED_OUT', 'CAPPED', 'FLAGGED', 'NO_BALANCE'].includes(
            row.recipient_status,
          ),
      ),
      cost_poisha: rows.reduce((total, row) => total + row.cost, 0),
      clicks: links.clicks,
      clickers: links.clickers,
      codes_made: codes.made,
      codes_redeemed: codes.redeemed,
      sales_attributed: sales.n,
      sales_attributed_amount: Number(sales.amount),
      attribution_days: days,
      bounced: 0,
      complained: 0,
    };
  }
}

interface MessageRow {
  recipient_status: string;
  message_status: string | null;
  delivery_status: string | null;
  n: number;
  cost: number;
}
