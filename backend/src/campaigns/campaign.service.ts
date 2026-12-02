import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Campaign, Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { FeatureService } from '../common/features/feature.service';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { SmsService } from '../sms/sms.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { EmailService } from '../email/email.service';
import {
  renderCampaignEmail,
  fromWithShopName,
  looksLikeEmail,
} from './campaign-email';
import { renderTemplate, SAMPLE_VALUES } from './campaign-template';
import { GroupPermission } from '../common/features/permission-catalog';
import { nextRunAt, Recurrence } from './campaign-schedule';
import { CampaignMessengerService } from './campaign-messenger.service';
import { CampaignInput, sampleText, validateCampaign } from './campaign-input';
import { EmailAllowanceService } from './email-allowance.service';
import { CampaignEstimateService } from './campaign-estimate.service';
import { CampaignRunnerService } from './campaign-runner.service';
import { SegmentService } from './segment.service';
import { shortUrl } from './short-link';

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

export interface CampaignDraft extends Partial<CampaignInput> {
  name: string;
}

const EDITABLE = ['DRAFT', 'SCHEDULED', 'PAUSED'] as const;

/** Campaigns: one-time, period and recurring (PLAN 23.1), their cost preview, test send and lifecycle (PLAN 23.5) */
@Injectable()
export class CampaignService {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly segments: SegmentService,
    private readonly estimator: CampaignEstimateService,
    private readonly sms: SmsService,
    private readonly features: FeatureService,
    private readonly config: ConfigService,
    private readonly queue: QueueService,
    private readonly runner: CampaignRunnerService,
    private readonly messenger: CampaignMessengerService,
    private readonly email: EmailService,
    private readonly allowances: EmailAllowanceService,
  ) {}

  async list(consumerId: number, status?: string) {
    const rows = await this.prisma.campaign.findMany({
      where: {
        consumer_id: consumerId,
        ...(status && { status: status as Campaign['status'] }),
      },
      orderBy: { id: 'desc' },
      include: {
        runs: { orderBy: { id: 'desc' }, take: 1 },
        segment: { select: { name: true } },
      },
    });
    return rows.map(({ runs, ...row }) => ({
      ...row,
      last_run: runs[0] ?? null,
    }));
  }

  async get(consumerId: number, id: number) {
    const row = await this.prisma.campaign.findFirst({
      where: { id, consumer_id: consumerId },
      include: {
        runs: { orderBy: { id: 'desc' }, take: 20 },
        segment: { select: { id: true, name: true } },
        promotion: { select: { id: true, name: true } },
      },
    });
    if (!row) throw new NotFoundException('Campaign not found.');
    return row;
  }

  async create(
    consumerId: number,
    userId: number | null,
    draft: CampaignDraft,
  ) {
    if (
      draft.channel === 'EMAIL' &&
      !(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))
    ) {
      throw new ForbiddenException(
        "Your plan doesn't include email messaging.",
      );
    }
    await this.assertPlanHasSms(consumerId, draft.channel ?? 'SMS');
    const input = await this.normalise(consumerId, draft, null);
    try {
      const row = await this.prisma.campaign.create({
        data: this.data(consumerId, input, userId),
      });
      return await this.get(consumerId, row.id);
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have a campaign with that name.',
        );
      }
      throw error;
    }
  }

  async update(consumerId: number, id: number, draft: Partial<CampaignDraft>) {
    const current = await this.get(consumerId, id);
    if (!(EDITABLE as readonly string[]).includes(current.status)) {
      throw new ConflictException(
        'Only a draft, scheduled or paused campaign can be edited.',
      );
    }
    await this.assertPlanHasSms(consumerId, current.channel);
    const input = await this.normalise(
      consumerId,
      { ...this.toInput(current), ...draft },
      current,
    );
    try {
      await this.prisma.campaign.update({
        where: { id },
        data: {
          ...this.data(consumerId, input, undefined),
          // A scheduled campaign keeps its place in line with the new rules
          ...(current.status === 'SCHEDULED' && {
            next_run_at: this.firstRun(input, new Date()),
          }),
        },
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have a campaign with that name.',
        );
      }
      throw error;
    }
    return this.get(consumerId, id);
  }

  async remove(consumerId: number, id: number): Promise<void> {
    const row = await this.get(consumerId, id);
    if (!['DRAFT', 'CANCELLED', 'COMPLETED'].includes(row.status)) {
      throw new ConflictException('Cancel the campaign before deleting it.');
    }
    await this.prisma.campaign.delete({ where: { id } });
  }

  /**
   * Sends the text to the shop's own phone (SMS) or address (email) so the shop sees it first. An SMS costs like any SMS; a test
   * email is sent on the transactional stream (it is addressed to the shop's own staff, and carries no unsubscribe link).
   */
  async testSend(
    consumerId: number,
    id: number,
    rawTarget: string | { phone?: string; email?: string },
    key: string,
  ) {
    const target =
      typeof rawTarget === 'string' ? { phone: rawTarget } : rawTarget;
    const campaign = await this.get(consumerId, id);
    if (campaign.channel === 'EMAIL') {
      return this.testSendEmail(consumerId, campaign, target.email, key);
    }
    await this.requireSms(consumerId);
    const phone = normalizeBdMobile(target.phone ?? '');
    if (!phone) {
      throw new BadRequestException('That is not a Bangladeshi mobile number.');
    }
    const text = sampleText({
      body: campaign.body,
      opt_out_link: campaign.opt_out_link,
      linkLength: shortUrl(this.config.shortLinkBaseUrl, 'x').length,
    });
    const outcome = await this.sms.send({
      consumerId,
      to: phone,
      body: `[TEST] ${text}`,
      type: 'P',
      idempotencyKey: `campaign-test:${consumerId}:${id}:${key}`,
      senderId: campaign.sender_id ?? undefined,
      purpose: 'campaign_test',
    });
    if (outcome.status === 'no_balance') {
      throw new ConflictException('Not enough balance to send a test message.');
    }
    if (outcome.status === 'no_provider') {
      throw new ForbiddenException('SMS sending is not available right now.');
    }
    return { status: outcome.status };
  }

  private async testSendEmail(
    consumerId: number,
    campaign: Awaited<ReturnType<CampaignService['get']>>,
    to: string | undefined,
    key: string,
  ) {
    await this.requireEmail(consumerId);
    const address = (to ?? '').trim().toLowerCase();
    if (!looksLikeEmail(address)) {
      throw new BadRequestException('That is not a valid email address.');
    }
    const shop = await this.prisma.consumer.findUniqueOrThrow({
      where: { id: consumerId },
      select: { company_name: true, email: true },
    });
    const values = { ...SAMPLE_VALUES, shop_name: shop.company_name };
    const rendered = renderCampaignEmail({
      subject: `[TEST] ${renderTemplate(campaign.subject ?? '', values)}`,
      shop: shop.company_name,
      body: renderTemplate(campaign.body, values),
      unsubscribeUrl: shortUrl(this.config.shortLinkBaseUrl, 'AbCdEfGhIj'),
      reason:
        'This is a test of your campaign. Customers get the real unsubscribe link here.',
    });
    const outcome = await this.email.send(
      {
        to: address,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        from: fromWithShopName(this.config.emailFrom, shop.company_name),
        replyTo: shop.email || undefined,
        kind: 'campaign-test',
        stream: 'transactional',
      },
      { idempotencyKey: `campaign-test:${consumerId}:${campaign.id}:${key}` },
    );
    if (outcome.status === 'no_provider') {
      throw new ForbiddenException('Email sending is not available right now.');
    }
    if (outcome.status === 'suppressed') {
      throw new ConflictException(
        'That address bounced or complained before, so it is not mailed.',
      );
    }
    return { status: outcome.status };
  }

  /** Starts or schedules a draft. Blocked when the balance cannot cover it (PLAN 23.5): the answer says how much is missing. */
  async send(consumerId: number, id: number) {
    const campaign = await this.get(consumerId, id);
    await this.requireChannel(consumerId, campaign.channel);
    if (campaign.status !== 'DRAFT') {
      throw new ConflictException('Only a draft campaign can be sent.');
    }
    const estimate = await this.estimator.estimate(
      consumerId,
      this.toInput(campaign),
    );
    if (estimate.sender_problem) {
      throw new ConflictException(
        estimate.sender_problem === 'sender_not_allowed'
          ? 'That sender ID is not assigned to your shop.'
          : 'No sender ID is set up for your shop yet. Ask support to assign one.',
      );
    }
    if (estimate.audience.reachable === 0) {
      throw new BadRequestException('This audience has nobody to send to.');
    }
    await this.assertEmailAllowance(consumerId, campaign.channel);
    if (estimate.shortfall_poisha > 0) {
      throw new ConflictException(
        `Not enough balance. ${estimate.shortfall_text} Top up and try again.`,
      );
    }
    const now = new Date();
    const next = this.firstRun(this.toInput(campaign), now);
    if (!next) {
      throw new BadRequestException('The schedule has no time left to run.');
    }
    await this.prisma.campaign.update({
      where: { id },
      data: { status: 'SCHEDULED', next_run_at: next },
    });
    if (next.getTime() <= now.getTime()) await this.kick(id, now);
    return this.get(consumerId, id);
  }

  async pause(consumerId: number, id: number) {
    const campaign = await this.get(consumerId, id);
    if (!['SCHEDULED', 'RUNNING'].includes(campaign.status)) {
      throw new ConflictException(
        'Only a scheduled or running campaign can be paused.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.campaign.update({
        where: { id },
        data: { status: 'PAUSED' },
      }),
      this.prisma.campaignRun.updateMany({
        where: { campaign_id: id, status: { in: ['PENDING', 'EXPANDING'] } },
        data: { status: 'PAUSED' },
      }),
    ]);
    return this.get(consumerId, id);
  }

  async resume(consumerId: number, id: number) {
    const campaign = await this.get(consumerId, id);
    await this.requireChannel(consumerId, campaign.channel);
    if (campaign.status !== 'PAUSED') {
      throw new ConflictException('Only a paused campaign can be resumed.');
    }
    await this.assertEmailAllowance(consumerId, campaign.channel);
    const now = new Date();
    const paused = await this.prisma.campaignRun.findFirst({
      where: { campaign_id: id, status: 'PAUSED' },
    });
    if (paused) {
      await this.prisma.$transaction([
        this.prisma.campaignRun.update({
          where: { id: paused.id },
          data: { status: 'PENDING' },
        }),
        this.prisma.campaign.update({
          where: { id },
          data: { status: 'RUNNING' },
        }),
      ]);
      await this.runner.enqueueRun(paused.id, now);
      this.processHere(paused.id);
      return this.get(consumerId, id);
    }
    const input = this.toInput(campaign);
    const next =
      input.kind === 'ONE_TIME'
        ? input.start_at && input.start_at.getTime() > now.getTime()
          ? input.start_at
          : now
        : nextRunAt(this.schedule(input), now);
    if (!next) {
      await this.prisma.campaign.update({
        where: { id },
        data: { status: 'COMPLETED', next_run_at: null },
      });
      return this.get(consumerId, id);
    }
    await this.prisma.campaign.update({
      where: { id },
      data: { status: 'SCHEDULED', next_run_at: next },
    });
    if (next.getTime() <= now.getTime()) await this.kick(id, now);
    return this.get(consumerId, id);
  }

  /** Stops the campaign for good and gives back the credit of messages still waiting (PLAN 23.5) */
  async cancel(consumerId: number, id: number) {
    const campaign = await this.get(consumerId, id);
    if (campaign.status === 'CANCELLED') {
      throw new ConflictException('This campaign is already cancelled.');
    }
    await this.prisma.$transaction([
      this.prisma.campaign.update({
        where: { id },
        data: { status: 'CANCELLED', next_run_at: null },
      }),
      this.prisma.campaignRun.updateMany({
        where: {
          campaign_id: id,
          status: { in: ['PENDING', 'EXPANDING', 'PAUSED'] },
        },
        data: { status: 'CANCELLED', finished_at: new Date() },
      }),
    ]);
    // Every run, finished ones too: messages of an earlier run may still wait in the SMS queue
    const runs = await this.prisma.campaignRun.findMany({
      where: { campaign_id: id },
      select: { id: true },
    });
    let released = 0;
    for (const run of runs) {
      released += await this.messenger.cancelQueued(run.id);
    }
    return { ...(await this.get(consumerId, id)), released_messages: released };
  }

  async runs(consumerId: number, id: number) {
    await this.get(consumerId, id);
    return this.prisma.campaignRun.findMany({
      where: { campaign_id: id, consumer_id: consumerId },
      orderBy: { id: 'desc' },
      take: 100,
    });
  }

  /** Who a campaign went to and what happened to each message; paged by id */
  async recipients(
    consumerId: number,
    id: number,
    query: {
      run_id?: number;
      status?: string;
      cursor?: number;
      limit?: number;
    },
  ) {
    await this.get(consumerId, id);
    const limit = Math.min(query.limit ?? 50, 200);
    const rows = await this.prisma.campaignRecipient.findMany({
      where: {
        consumer_id: consumerId,
        campaign_id: id,
        ...(query.run_id !== undefined && { run_id: query.run_id }),
        ...(query.status && { status: query.status as never }),
        ...(query.cursor !== undefined && { id: { lt: BigInt(query.cursor) } }),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { customer: { select: { name: true } } },
    });
    const page = rows.slice(0, limit);
    const ids = page.flatMap((row) =>
      row.sms_message_id ? [row.sms_message_id] : [],
    );
    const messages = ids.length
      ? await this.prisma.smsMessage.findMany({
          where: { id: { in: ids }, consumer_id: consumerId },
          select: {
            id: true,
            status: true,
            delivery_status: true,
            charged_poisha: true,
          },
        })
      : [];
    const byId = new Map(messages.map((m) => [m.id, m]));
    // Email recipients: what the provider's webhook told us about the mail (delivered, bounced, complained)
    const mailIds = page.flatMap((row) => (row.email ? [row.id] : []));
    const mailLogs = mailIds.length
      ? await this.prisma.emailLog.findMany({
          where: { consumer_id: consumerId, recipient_id: { in: mailIds } },
          orderBy: { id: 'asc' },
          select: { recipient_id: true, status: true },
        })
      : [];
    const mailStatus = new Map(
      mailLogs.map((log) => [log.recipient_id, log.status]),
    );
    return {
      items: page.map((row) => {
        const message = row.sms_message_id
          ? byId.get(row.sms_message_id)
          : undefined;
        return {
          id: Number(row.id),
          run_id: row.run_id,
          customer_id: row.customer_id,
          customer_name: row.customer?.name ?? null,
          phone: row.phone,
          email: row.email,
          status: row.status,
          error: row.error,
          message_status: message?.status ?? mailStatus.get(row.id) ?? null,
          delivery_status:
            message?.delivery_status ??
            (mailStatus.get(row.id) === 'DELIVERED' ||
            mailStatus.get(row.id) === 'COMPLAINED'
              ? 'DELIVERED'
              : mailStatus.get(row.id) === 'BOUNCED'
                ? 'UNDELIVERED'
                : null),
          charged_poisha: message?.charged_poisha ?? 0,
        };
      }),
      next_cursor:
        rows.length > limit ? Number(page[page.length - 1].id) : null,
    };
  }

  // -------------------------------------------------------------- helpers

  /**
   * Sending needs the permission of the campaign's channel: `campaigns.send` for SMS, `campaigns.send_email` for email (D-112).
   * The routes only require `campaigns.view`, because the guard cannot choose by what the campaign is.
   */
  async assertCanSend(
    consumerId: number,
    id: number,
    permissions: readonly string[] | undefined,
  ) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, consumer_id: consumerId },
      select: { channel: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found.');
    const needed =
      campaign.channel === 'EMAIL'
        ? GroupPermission.campaignsSendEmail
        : GroupPermission.campaignsSend;
    if (!permissions?.includes(needed)) {
      throw new ForbiddenException(
        campaign.channel === 'EMAIL'
          ? 'You need the Send email campaigns permission for an email campaign.'
          : 'You need the Send campaigns permission for an SMS campaign.',
      );
    }
  }

  /** An email campaign cannot be started or resumed once the plan's monthly email allowance is used up (D-120); the test send is exempt */
  private async assertEmailAllowance(
    consumerId: number,
    channel: 'SMS' | 'EMAIL',
  ) {
    if (channel !== 'EMAIL') return;
    const allowance = await this.allowances.status(consumerId);
    if (allowance.remaining !== null && allowance.remaining <= 0) {
      throw new ConflictException(this.allowances.usedUpMessage(allowance));
    }
  }

  /** An SMS draft is refused when the plan lacks SMS, so an email-only plan never holds an SMS campaign or automation */
  private async assertPlanHasSms(consumerId: number, channel: 'SMS' | 'EMAIL') {
    if (
      channel === 'SMS' &&
      !(await this.features.has(consumerId, FEATURE_KEYS.messagingSms))
    ) {
      throw new ForbiddenException("Your plan doesn't include SMS messaging.");
    }
  }

  private requireChannel(consumerId: number, channel: 'SMS' | 'EMAIL') {
    return channel === 'EMAIL'
      ? this.requireEmail(consumerId)
      : this.requireSms(consumerId);
  }

  private async requireEmail(consumerId: number) {
    if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))) {
      throw new ForbiddenException(
        "Your plan doesn't include email messaging.",
      );
    }
    if (!this.email.isConfigured()) {
      throw new ForbiddenException('Email sending is not available right now.');
    }
  }

  private async requireSms(consumerId: number) {
    if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingSms))) {
      throw new ForbiddenException("Your plan doesn't include SMS messaging.");
    }
    if (!this.sms.isConfigured()) {
      throw new ForbiddenException('SMS sending is not available right now.');
    }
  }

  /** Hands a run that is due right now to the worker (or runs it here when there is no queue) */
  private async kick(id: number, now: Date) {
    const run = await this.runner.startRun(id, now);
    if (run) this.processHere(run.id);
  }

  /** Without a queue (development) nothing else would send the run, so it is processed here, in the background */
  private processHere(runId: number) {
    if (this.queue.isEnabled()) return;
    void this.runner
      .processRun(runId)
      .catch((error: unknown) =>
        this.logger.error(`Campaign run ${runId} failed: ${String(error)}`),
      );
  }

  private schedule(input: CampaignInput) {
    return {
      kind: input.kind,
      start_at: input.start_at,
      end_at: input.end_at,
      send_minute: input.send_minute,
      recurrence: input.recurrence as Recurrence | null,
    };
  }

  /** The first moment a campaign runs: now for a one-time campaign without a time */
  private firstRun(input: CampaignInput, now: Date): Date | null {
    if (input.kind === 'ONE_TIME') return input.start_at ?? now;
    return nextRunAt(this.schedule(input), now);
  }

  private toInput(row: Campaign): CampaignInput {
    return {
      name: row.name,
      kind: row.kind,
      channel: row.channel,
      subject: row.subject,
      body: row.body,
      template_id: row.template_id,
      segment_id: row.segment_id,
      sender_id: row.sender_id,
      promotion_id: row.promotion_id,
      unique_codes: row.unique_codes,
      offer_url: row.offer_url,
      opt_out_link: row.opt_out_link,
      start_at: row.start_at,
      end_at: row.end_at,
      send_minute: row.send_minute,
      recurrence: row.recurrence,
    };
  }

  private data(
    consumerId: number,
    input: CampaignInput,
    userId: number | null | undefined,
  ): Prisma.CampaignUncheckedCreateInput {
    return {
      consumer_id: consumerId,
      name: input.name.trim(),
      kind: input.kind,
      channel: input.channel,
      subject: input.channel === 'EMAIL' ? (input.subject ?? '').trim() : null,
      body: input.body.trim(),
      template_id: input.template_id,
      segment_id: input.segment_id,
      sender_id: input.sender_id,
      promotion_id: input.promotion_id,
      unique_codes: input.unique_codes,
      offer_url: input.offer_url,
      opt_out_link: input.opt_out_link,
      start_at: input.start_at,
      end_at: input.end_at,
      send_minute: input.send_minute,
      recurrence: input.recurrence ?? Prisma.DbNull,
      created_by_user_id: userId ?? undefined,
    };
  }

  /** Fills defaults, checks the shop owns what it points at, and refuses what the rules refuse */
  private async normalise(
    consumerId: number,
    draft: CampaignDraft,
    current: Campaign | null,
  ): Promise<CampaignInput> {
    let body = draft.body;
    const templateId = draft.template_id ?? null;
    if (templateId !== null) {
      const template = await this.prisma.messageTemplate.findFirst({
        where: { id: templateId, consumer_id: consumerId },
      });
      if (!template) throw new NotFoundException('Template not found.');
      if (body === undefined || !body.trim()) body = template.body;
    }
    const input: CampaignInput = {
      name: draft.name,
      kind: draft.kind ?? current?.kind ?? 'ONE_TIME',
      // The channel is chosen when the campaign is made and never changed afterwards
      channel: current?.channel ?? draft.channel ?? 'SMS',
      subject: draft.subject?.trim() || null,
      body: body ?? '',
      template_id: templateId,
      segment_id: draft.segment_id ?? null,
      sender_id: draft.sender_id?.trim() || null,
      promotion_id: draft.promotion_id ?? null,
      unique_codes: draft.unique_codes ?? false,
      offer_url: draft.offer_url?.trim() || null,
      opt_out_link: draft.opt_out_link ?? false,
      start_at: draft.start_at ?? null,
      end_at: draft.end_at ?? null,
      send_minute: draft.send_minute ?? null,
      recurrence: draft.recurrence ?? null,
    };
    if (current && draft.channel && draft.channel !== current.channel) {
      throw new BadRequestException(
        'The channel of a campaign cannot be changed. Make a new campaign.',
      );
    }
    const problems = validateCampaign(input);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    if (input.segment_id !== null) {
      const segment = await this.segments.get(consumerId, input.segment_id);
      if (input.channel === 'EMAIL' && segment.filter.mode === 'LIST') {
        throw new BadRequestException(
          'A pasted list of phone numbers cannot be used for an email campaign. Choose an audience of customers.',
        );
      }
    }
    if (input.promotion_id !== null) {
      const promotion = await this.prisma.promotion.findFirst({
        where: { id: input.promotion_id, consumer_id: consumerId },
        select: { id: true },
      });
      if (!promotion) throw new NotFoundException('Promotion not found.');
    }
    if (input.kind !== 'RECURRING') input.recurrence = null;
    if (input.kind !== 'PERIOD') input.send_minute = null;
    return input;
  }
}
