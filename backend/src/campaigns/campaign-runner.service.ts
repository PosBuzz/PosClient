import { Injectable } from '@nestjs/common';
import { CampaignRecipientStatus, Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { FeatureService } from '../common/features/feature.service';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { SmsService } from '../sms/sms.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { nextRunAt, Recurrence } from './campaign-schedule';
import {
  CampaignMessengerService,
  EmailSpec,
  MessageSpec,
} from './campaign-messenger.service';
import { SegmentFilter } from './segment-filter';
import { SegmentService } from './segment.service';
import { CampaignEstimateService } from './campaign-estimate.service';
import {
  EmailAllowance,
  EmailAllowanceService,
} from './email-allowance.service';

export const CAMPAIGN_EXPAND_JOB = 'campaign.expand';
export const BATCH = 200;
/** A run left expanding this long without progress is picked up again (the worker that had it died) */
export const STALE_RUN_MS = 5 * 60_000;
/** An email run that used its batch waits this long, so the other shops' runs go first */
export const EMAIL_YIELD_MS = 3_000;
/** An email run that used its shop's hourly allowance looks again after this long (less than STALE_RUN_MS) */
export const EMAIL_WAIT_MS = 4 * 60_000;

/**
 * Runs campaigns (PLAN 23.1 and 23.5). `startRun` turns a due schedule into a run and queues it; `processRun` walks the
 * audience in pages, sends each person through the normal SMS pipeline and keeps its place in `cursor_customer_id`, so a
 * restart carries on where it stopped without messaging anyone twice (every message has the key `campaign:<run>:<phone>`).
 */
@Injectable()
export class CampaignRunnerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly segments: SegmentService,
    private readonly messenger: CampaignMessengerService,
    private readonly queue: QueueService,
    private readonly features: FeatureService,
    private readonly sms: SmsService,
    private readonly estimator: CampaignEstimateService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
    private readonly allowances: EmailAllowanceService,
  ) {}

  /** Called every minute by the worker: starts what is due and re-queues runs a dead worker left behind */
  async tick(now: Date = new Date()) {
    const due = await this.prisma.campaign.findMany({
      where: { status: 'SCHEDULED', next_run_at: { lte: now } },
      select: { id: true },
      orderBy: { next_run_at: 'asc' },
      take: 50,
    });
    let started = 0;
    for (const campaign of due) {
      if (await this.startRun(campaign.id, now)) started += 1;
    }
    const stale = await this.prisma.campaignRun.findMany({
      where: {
        status: { in: ['PENDING', 'EXPANDING'] },
        updated_at: { lt: new Date(now.getTime() - STALE_RUN_MS) },
      },
      select: { id: true },
      take: 50,
    });
    for (const run of stale) await this.enqueueRun(run.id, now, true);
    return { started, requeued: stale.length };
  }

  /**
   * Makes the run for the campaign's due occurrence. The conditional update means two workers (or the API and a worker)
   * starting the same occurrence make one run. A balance that cannot cover the audience stops the run before it sends
   * anything (PLAN 23.5).
   */
  async startRun(campaignId: number, now: Date = new Date()) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
    });
    if (!campaign || campaign.status !== 'SCHEDULED' || !campaign.next_run_at) {
      return null;
    }
    if (campaign.next_run_at.getTime() > now.getTime()) return null;
    const scheduledFor = campaign.next_run_at;
    const claimed = await this.prisma.campaign.updateMany({
      where: { id: campaignId, status: 'SCHEDULED', next_run_at: scheduledFor },
      data: { status: 'RUNNING', next_run_at: null, last_run_at: now },
    });
    if (!claimed.count) return null;
    let run;
    try {
      run = await this.prisma.campaignRun.create({
        data: {
          consumer_id: campaign.consumer_id,
          campaign_id: campaignId,
          scheduled_for: scheduledFor,
          estimated_poisha: 0,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return null;
      }
      throw error;
    }
    const problem = await this.preflight(campaign.consumer_id, campaign, true);
    if (problem) {
      await this.finishRun(run.id, 'STOPPED', problem, now);
      await this.afterRun(campaignId);
      return null;
    }
    await this.enqueueRun(run.id, now);
    return run;
  }

  async enqueueRun(
    runId: number,
    now: Date = new Date(),
    stale = false,
    delayMs?: number,
  ) {
    if (!this.queue.isEnabled()) return;
    // A fresh key for a re-queue: the first job id may still sit in the queue's completed set
    const key = stale
      ? `campaign-run:${runId}:${now.getTime()}`
      : `campaign-run:${runId}`;
    await this.queue.enqueue(
      'campaign.expand',
      CAMPAIGN_EXPAND_JOB,
      { run_id: runId },
      { idempotencyKey: key, ...(delayMs ? { delayMs } : {}) },
    );
  }

  /** Sends the run's messages; safe to call again after a crash or a retry */
  async processRun(runId: number) {
    const run = await this.prisma.campaignRun.findUnique({
      where: { id: runId },
      include: {
        campaign: {
          include: {
            segment: true,
            consumer: { select: { company_name: true, email: true } },
          },
        },
      },
    });
    if (!run || !['PENDING', 'EXPANDING'].includes(run.status)) {
      return { result: 'skipped' as const };
    }
    const campaign = run.campaign;
    const problem = await this.preflight(campaign.consumer_id, campaign, false);
    if (problem) {
      await this.finishRun(runId, 'FAILED', problem);
      await this.pauseAfterFailure(campaign.id);
      return { result: 'failed' as const };
    }
    await this.prisma.campaignRun.update({
      where: { id: runId },
      data: { status: 'EXPANDING', started_at: run.started_at ?? new Date() },
    });
    const filter = campaign.segment
      ? (campaign.segment.filter as unknown as SegmentFilter)
      : null;
    if (campaign.channel === 'EMAIL') {
      return this.processEmailRun(
        run.id,
        run.cursor_customer_id,
        campaign,
        filter,
      );
    }
    const spec: MessageSpec = {
      consumerId: campaign.consumer_id,
      shopName: campaign.consumer.company_name,
      body: campaign.body,
      senderId: campaign.sender_id,
      type: 'P',
      purpose: 'campaign',
      campaignId: campaign.id,
      promotionId: campaign.promotion_id,
      uniqueCodes: campaign.unique_codes,
      offerUrl: campaign.offer_url,
      optOutLink: campaign.opt_out_link,
    };
    let cursor = run.cursor_customer_id;
    for (;;) {
      const state = await this.prisma.campaignRun.findUniqueOrThrow({
        where: { id: runId },
        select: { status: true },
      });
      if (state.status !== 'EXPANDING') {
        return { result: state.status.toLowerCase() };
      }
      const page = await this.segments.audience(
        campaign.consumer_id,
        filter,
        cursor,
        BATCH,
      );
      const outcome = await this.handlePage(
        runId,
        campaign.id,
        campaign.kind,
        spec,
        page.rows,
      );
      if (outcome === 'no_balance') {
        await this.finishRun(runId, 'STOPPED', 'Stopped: the balance ran out');
        await this.afterRun(campaign.id);
        return { result: 'stopped' as const };
      }
      if (outcome === 'blocked') {
        await this.prisma.$transaction([
          this.prisma.campaignRun.update({
            where: { id: runId },
            data: {
              status: 'PAUSED',
              error: 'Paused: sending is switched off. Resume when it is back.',
            },
          }),
          this.prisma.campaign.updateMany({
            where: { id: campaign.id, status: 'RUNNING' },
            data: { status: 'PAUSED' },
          }),
        ]);
        return { result: 'paused' as const };
      }
      cursor = page.next_cursor ?? cursor;
      await this.prisma.campaignRun.update({
        where: { id: runId },
        data: { cursor_customer_id: cursor },
      });
      if (page.next_cursor === null) break;
    }
    await this.finishRun(runId, 'COMPLETED', null);
    await this.afterRun(campaign.id);
    return { result: 'completed' as const };
  }

  // ---------------------------------------------------------------- email

  /**
   * An email campaign run (D-112). Same walk as SMS (keyset audience, a recipient row per address, one key per mail), with two
   * differences: it hands over after each batch (`EMAIL_CAMPAIGN_BATCH`) by queueing itself again, so another shop's run gets
   * its turn; and a shop sends at most `EMAIL_CAMPAIGN_MAX_PER_HOUR` campaign emails an hour, after which the run waits and carries
   * on. Nothing is charged: the price of email is not decided (PLAN Q4).
   */
  private async processEmailRun(
    runId: number,
    startCursor: number,
    campaign: {
      id: number;
      consumer_id: number;
      kind: string;
      subject: string | null;
      body: string;
      promotion_id: number | null;
      unique_codes: boolean;
      offer_url: string | null;
      consumer: { company_name: string; email: string };
    },
    filter: SegmentFilter | null,
  ) {
    const spec: EmailSpec = {
      consumerId: campaign.consumer_id,
      shopName: campaign.consumer.company_name,
      shopEmail: campaign.consumer.email,
      subject: campaign.subject ?? '',
      body: campaign.body,
      campaignId: campaign.id,
      promotionId: campaign.promotion_id,
      uniqueCodes: campaign.unique_codes,
      offerUrl: campaign.offer_url,
    };
    const batch = this.config.emailCampaignBatch;
    const perHour = this.config.emailCampaignMaxPerHour;
    let cursor = startCursor;
    let handled = 0;
    for (;;) {
      const state = await this.prisma.campaignRun.findUniqueOrThrow({
        where: { id: runId },
        select: { status: true },
      });
      if (state.status !== 'EXPANDING') {
        return { result: state.status.toLowerCase() };
      }
      const sentLastHour = await this.prisma.campaignRecipient.count({
        where: {
          consumer_id: campaign.consumer_id,
          email: { not: null },
          status: 'ACCEPTED',
          created_at: { gte: new Date(Date.now() - 3_600_000) },
        },
      });
      const room = perHour - sentLastHour;
      if (room <= 0) {
        if (!this.queue.isEnabled()) {
          await this.finishRun(
            runId,
            'STOPPED',
            'Stopped: the hourly email limit was reached',
          );
          await this.afterRun(campaign.id);
          return { result: 'stopped' as const };
        }
        // Wait, then carry on: well inside the five minutes after which a silent run is re-queued
        await this.touch(runId, cursor);
        await this.enqueueRun(runId, new Date(), true, EMAIL_WAIT_MS);
        return { result: 'waiting' as const };
      }
      // The plan's monthly allowance (D-120): send up to what is left, then pause with the reason. No overdraft.
      const allowance = await this.allowances.status(campaign.consumer_id);
      if (allowance.remaining !== null && allowance.remaining <= 0) {
        const more = await this.segments.emailAudience(
          campaign.consumer_id,
          filter,
          cursor,
          1,
        );
        if (more.rows.length === 0) break;
        return this.pauseForAllowance(runId, campaign.id, allowance);
      }
      const page = await this.segments.emailAudience(
        campaign.consumer_id,
        filter,
        cursor,
        Math.min(batch - handled, room, allowance.remaining ?? Infinity),
      );
      const outcome = await this.handleEmailPage(
        runId,
        campaign.id,
        campaign.kind,
        spec,
        page.rows,
      );
      if (outcome === 'blocked') {
        await this.prisma.$transaction([
          this.prisma.campaignRun.update({
            where: { id: runId },
            data: {
              status: 'PAUSED',
              error:
                'Paused: email sending is not available. Resume when it is back.',
            },
          }),
          this.prisma.campaign.updateMany({
            where: { id: campaign.id, status: 'RUNNING' },
            data: { status: 'PAUSED' },
          }),
        ]);
        return { result: 'paused' as const };
      }
      cursor = page.next_cursor ?? cursor;
      await this.touch(runId, cursor);
      if (page.next_cursor === null) break;
      handled += page.rows.length;
      if (handled >= batch && this.queue.isEnabled()) {
        // Hand over: the run goes to the back of the queue
        await this.enqueueRun(runId, new Date(), true, EMAIL_YIELD_MS);
        return { result: 'yielded' as const };
      }
    }
    await this.finishRun(runId, 'COMPLETED', null);
    await this.afterRun(campaign.id);
    return { result: 'completed' as const };
  }

  /** The allowance ran out with people still to mail: the run and the campaign pause, and say why in plain words */
  private async pauseForAllowance(
    runId: number,
    campaignId: number,
    allowance: EmailAllowance,
  ) {
    const sentence = `Paused: ${this.allowances.usedUpMessage(allowance)} The rest of the audience was not mailed. Resume after it resets.`;
    await this.prisma.$transaction([
      this.prisma.campaignRun.update({
        where: { id: runId },
        data: { status: 'PAUSED', error: sentence },
      }),
      this.prisma.campaign.updateMany({
        where: { id: campaignId, status: 'RUNNING' },
        data: { status: 'PAUSED' },
      }),
    ]);
    return { result: 'paused' as const };
  }

  private touch(runId: number, cursor: number) {
    return this.prisma.campaignRun.update({
      where: { id: runId },
      data: { cursor_customer_id: cursor },
    });
  }

  private async handleEmailPage(
    runId: number,
    campaignId: number,
    kind: string,
    spec: EmailSpec,
    rows: Awaited<ReturnType<SegmentService['emailAudience']>>['rows'],
  ): Promise<'ok' | 'blocked'> {
    // A period campaign mails each person once: "customers not yet reached" (PLAN 23.1)
    const reached =
      kind === 'PERIOD' && rows.length
        ? new Set(
            (
              await this.prisma.campaignRecipient.findMany({
                where: {
                  campaign_id: campaignId,
                  run_id: { not: runId },
                  email: { in: rows.map((row) => row.email) },
                  status: { in: ['ACCEPTED', 'OPTED_OUT'] },
                },
                select: { email: true },
              })
            ).map((r) => r.email),
          )
        : new Set<string | null>();
    for (const row of rows) {
      if (reached.has(row.email)) continue;
      const created = await this.prisma.campaignRecipient.createManyAndReturn({
        data: [
          {
            consumer_id: spec.consumerId,
            campaign_id: campaignId,
            run_id: runId,
            customer_id: row.customer_id,
            email: row.email,
          },
        ],
        skipDuplicates: true,
      });
      const recipient =
        created[0] ??
        (await this.prisma.campaignRecipient.findUniqueOrThrow({
          where: { run_id_email: { run_id: runId, email: row.email } },
        }));
      // Already handled before a crash or retry
      if (recipient.status !== 'PENDING') continue;
      const result = await this.messenger.sendEmail(
        spec,
        {
          customerId: row.customer_id,
          name: row.name,
          phone: row.phone,
          email: row.email,
          points: row.points,
          due: row.due,
          lastPurchase: row.last_purchase,
        },
        `campaign:${runId}:${row.email}`,
        recipient.id,
      );
      // Nothing could be sent: the person stays pending and is handled again when sending is back
      if (result.status === 'no_provider') return 'blocked';
      const status: CampaignRecipientStatus =
        result.status === 'opted_out' || result.status === 'suppressed'
          ? 'OPTED_OUT'
          : result.status === 'invalid_email'
            ? 'INVALID_NUMBER'
            : 'ACCEPTED';
      await this.prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: {
          status,
          error:
            result.status === 'suppressed'
              ? 'This address bounced or complained before'
              : result.status === 'invalid_email'
                ? 'Not a valid email address'
                : null,
        },
      });
    }
    return 'ok';
  }

  // ---------------------------------------------------------------- inside

  private async handlePage(
    runId: number,
    campaignId: number,
    kind: string,
    spec: MessageSpec,
    rows: Awaited<ReturnType<SegmentService['audience']>>['rows'],
  ): Promise<'ok' | 'no_balance' | 'blocked'> {
    const phones = rows.flatMap((row) => {
      const phone = normalizeBdMobile(row.phone);
      return phone ? [phone] : [];
    });
    // A period campaign messages each person once: "customers not yet reached" (PLAN 23.1)
    const reached =
      kind === 'PERIOD' && phones.length
        ? new Set(
            (
              await this.prisma.campaignRecipient.findMany({
                where: {
                  campaign_id: campaignId,
                  run_id: { not: runId },
                  phone: { in: phones },
                  status: { in: ['ACCEPTED', 'CAPPED', 'OPTED_OUT'] },
                },
                select: { phone: true },
              })
            ).map((r) => r.phone),
          )
        : new Set<string>();
    for (const row of rows) {
      const phone = normalizeBdMobile(row.phone);
      if (!phone) {
        await this.record(
          runId,
          campaignId,
          spec.consumerId,
          row.customer_id,
          row.phone,
          'INVALID_NUMBER',
          null,
          'Not a Bangladeshi mobile number',
        );
        continue;
      }
      if (reached.has(phone)) continue;
      const created = await this.prisma.campaignRecipient.createManyAndReturn({
        data: [
          {
            consumer_id: spec.consumerId,
            campaign_id: campaignId,
            run_id: runId,
            customer_id: row.customer_id,
            phone,
          },
        ],
        skipDuplicates: true,
      });
      const recipient =
        created[0] ??
        (await this.prisma.campaignRecipient.findUniqueOrThrow({
          where: { run_id_phone: { run_id: runId, phone } },
        }));
      // Already handled before a crash or retry
      if (recipient.status !== 'PENDING') continue;
      const result = await this.messenger.send(
        spec,
        {
          customerId: row.customer_id,
          name: row.name,
          phone,
          points: row.points,
          due: row.due,
          lastPurchase: row.last_purchase,
        },
        `campaign:${runId}:${phone}`,
        recipient.id,
      );
      // Nothing could be sent: the person stays pending and is handled again when sending is back
      if (result.status === 'blocked' || result.status === 'no_provider') {
        return 'blocked';
      }
      const messageId = 'messageId' in result ? BigInt(result.messageId) : null;
      const status = ((): CampaignRecipientStatus => {
        switch (result.status) {
          case 'accepted':
          case 'duplicate':
            return 'ACCEPTED';
          case 'opted_out':
            return 'OPTED_OUT';
          case 'capped':
            return 'CAPPED';
          case 'flagged':
            return 'FLAGGED';
          case 'no_balance':
            return 'NO_BALANCE';
          case 'invalid_number':
            return 'INVALID_NUMBER';
          case 'sender_not_allowed':
          case 'no_sender':
            return 'FAILED';
        }
      })();
      await this.prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: {
          status,
          sms_message_id: messageId,
          error:
            status === 'FAILED' ? `Could not send (${result.status})` : null,
        },
      });
      if (result.status === 'no_balance') return 'no_balance';
    }
    return 'ok';
  }

  private async record(
    runId: number,
    campaignId: number,
    consumerId: number,
    customerId: number | null,
    phone: string,
    status: CampaignRecipientStatus,
    messageId: bigint | null,
    error: string | null,
  ) {
    await this.prisma.campaignRecipient.createMany({
      data: [
        {
          consumer_id: consumerId,
          campaign_id: campaignId,
          run_id: runId,
          customer_id: customerId,
          phone,
          status,
          sms_message_id: messageId,
          error,
        },
      ],
      skipDuplicates: true,
    });
  }

  /** Something that stops a run before it sends: no plan feature, no provider, or not enough balance for the audience */
  private async preflight(
    consumerId: number,
    campaign: {
      body: string;
      segment_id: number | null;
      sender_id: string | null;
      opt_out_link: boolean;
      channel?: 'SMS' | 'EMAIL';
    },
    checkBalance: boolean,
  ): Promise<string | null> {
    if (campaign.channel === 'EMAIL') {
      if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))) {
        return "Your plan doesn't include email messaging.";
      }
      if (!this.email.isConfigured()) {
        return 'Email sending is not available right now.';
      }
      // No balance check: email is not charged yet (PLAN Q4). The plan's monthly allowance is a hard stop (D-120).
      const allowance = await this.allowances.status(consumerId);
      if (allowance.remaining !== null && allowance.remaining <= 0) {
        return this.allowances.usedUpMessage(allowance);
      }
      return null;
    }
    if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingSms))) {
      return "Your plan doesn't include SMS messaging.";
    }
    if (!this.sms.isConfigured()) {
      return 'SMS sending is not available right now.';
    }
    if (checkBalance) {
      const estimate = await this.estimator.estimate(consumerId, campaign);
      if (estimate.shortfall_poisha > 0) {
        return `Not enough balance: ${estimate.shortfall_text}`;
      }
    }
    return null;
  }

  private async finishRun(
    runId: number,
    status: 'COMPLETED' | 'STOPPED' | 'FAILED',
    error: string | null,
    now: Date = new Date(),
  ) {
    const groups = await this.prisma.campaignRecipient.groupBy({
      by: ['status'],
      where: { run_id: runId },
      _count: { _all: true },
    });
    const count = (...names: string[]) =>
      groups
        .filter((g) => names.includes(g.status))
        .reduce((sum, g) => sum + g._count._all, 0);
    await this.prisma.campaignRun.update({
      where: { id: runId },
      data: {
        status,
        error,
        finished_at: now,
        audience_total: groups.reduce((sum, g) => sum + g._count._all, 0),
        accepted: count('ACCEPTED'),
        skipped: count('OPTED_OUT', 'CAPPED', 'FLAGGED', 'CANCELLED'),
        failed: count('FAILED', 'INVALID_NUMBER', 'NO_BALANCE'),
      },
    });
  }

  /** After a run ends: a repeating campaign waits for its next occurrence, anything else is finished */
  private async afterRun(campaignId: number) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
    });
    if (!campaign || campaign.status !== 'RUNNING') return;
    const next =
      campaign.kind === 'ONE_TIME'
        ? null
        : nextRunAt(
            {
              kind: campaign.kind,
              start_at: campaign.start_at,
              end_at: campaign.end_at,
              send_minute: campaign.send_minute,
              recurrence: campaign.recurrence as unknown as Recurrence | null,
            },
            new Date(),
          );
    await this.prisma.campaign.update({
      where: { id: campaignId },
      data: next
        ? { status: 'SCHEDULED', next_run_at: next }
        : { status: 'COMPLETED', next_run_at: null },
    });
  }

  private async pauseAfterFailure(campaignId: number) {
    await this.prisma.campaign.updateMany({
      where: { id: campaignId, status: 'RUNNING' },
      data: { status: 'PAUSED' },
    });
  }
}
