import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Automation, AutomationTrigger, Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { FeatureService } from '../common/features/feature.service';
import { PrismaService } from '../prisma/prisma.service';
import { SmsService } from '../sms/sms.service';
import { isTransactionalTrigger, parseTriggerParams } from './automation-rules';
import {
  CAMPAIGN_EMAIL_BODY_MAX,
  CAMPAIGN_SUBJECT_MAX,
} from './campaign-email';
import { SUBJECT_VARIABLES, validateMessageParts } from './campaign-input';
import { extractVariables } from './campaign-template';
import { GroupPermission } from '../common/features/permission-catalog';
import { SegmentService } from './segment.service';

export interface AutomationInput {
  name: string;
  trigger: AutomationTrigger;
  params: unknown;
  delay_minutes: number;
  window_start: Date | null;
  window_end: Date | null;
  body: string;
  /** SMS (the default) or EMAIL (D-132); chosen when the automation is made */
  channel: 'SMS' | 'EMAIL';
  /** Email only: the subject line, with {customer_name} and {shop_name} */
  subject: string | null;
  template_id: number | null;
  segment_id: number | null;
  sender_id: string | null;
  promotion_id: number | null;
  unique_codes: boolean;
  offer_url: string | null;
  opt_out_link: boolean;
}

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

/** Automations: a message that goes out when something happens to a customer (PLAN 23.2) */
@Injectable()
export class AutomationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly segments: SegmentService,
    private readonly features: FeatureService,
    private readonly sms: SmsService,
  ) {}

  async list(consumerId: number) {
    const rows = await this.prisma.automation.findMany({
      where: { consumer_id: consumerId },
      orderBy: { id: 'desc' },
    });
    const counts = await this.prisma.automationOccurrence.groupBy({
      by: ['automation_id', 'status'],
      where: { consumer_id: consumerId },
      _count: { _all: true },
    });
    return rows.map((row) => ({
      ...row,
      occurrences: Object.fromEntries(
        counts
          .filter((c) => c.automation_id === row.id)
          .map((c) => [c.status, c._count._all]),
      ),
    }));
  }

  async get(consumerId: number, id: number) {
    const row = await this.prisma.automation.findFirst({
      where: { id, consumer_id: consumerId },
    });
    if (!row) throw new NotFoundException('Automation not found.');
    return row;
  }

  async create(
    consumerId: number,
    userId: number | null,
    draft: Partial<AutomationInput> & {
      name: string;
      trigger: AutomationTrigger;
    },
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
    const input = await this.normalise(consumerId, draft);
    try {
      return await this.prisma.automation.create({
        data: {
          ...this.data(input),
          consumer_id: consumerId,
          created_by_user_id: userId,
        },
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have an automation with that name.',
        );
      }
      throw error;
    }
  }

  async update(
    consumerId: number,
    id: number,
    draft: Partial<AutomationInput>,
  ) {
    const current = await this.get(consumerId, id);
    if (current.status === 'ACTIVE') {
      throw new ConflictException('Pause the automation before editing it.');
    }
    if (draft.channel !== undefined && draft.channel !== current.channel) {
      throw new BadRequestException(
        'The channel of an automation cannot be changed. Make a new automation instead.',
      );
    }
    await this.assertPlanHasSms(consumerId, current.channel);
    const input = await this.normalise(consumerId, {
      ...this.toInput(current),
      ...draft,
    });
    try {
      return await this.prisma.automation.update({
        where: { id },
        data: this.data(input),
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException(
          'You already have an automation with that name.',
        );
      }
      throw error;
    }
  }

  async remove(consumerId: number, id: number): Promise<void> {
    const row = await this.get(consumerId, id);
    if (row.status === 'ACTIVE') {
      throw new ConflictException('Pause the automation before deleting it.');
    }
    await this.prisma.automation.delete({ where: { id } });
  }

  /**
   * Switching an automation on or off needs the permission of its channel: `campaigns.send` for SMS, `campaigns.send_email` for
   * email (D-132). The routes only require `campaigns.view`, because the guard cannot choose by what the automation is.
   */
  private async assertCanSwitch(
    automation: { channel: 'SMS' | 'EMAIL' },
    permissions: readonly string[] | undefined,
  ) {
    const email = automation.channel === 'EMAIL';
    const needed = email
      ? GroupPermission.campaignsSendEmail
      : GroupPermission.campaignsSend;
    if (!permissions?.includes(needed)) {
      throw new ForbiddenException(
        email
          ? 'You need the Send email campaigns permission to switch an email automation on or off.'
          : 'You need the Send campaigns permission to switch an SMS automation on or off.',
      );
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

  async activate(
    consumerId: number,
    id: number,
    permissions?: readonly string[],
  ) {
    const automation = await this.get(consumerId, id);
    await this.assertCanSwitch(automation, permissions);
    if (automation.channel === 'EMAIL') {
      if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))) {
        throw new ForbiddenException(
          "Your plan doesn't include email messaging.",
        );
      }
      return this.prisma.automation.update({
        where: { id },
        data: { status: 'ACTIVE' },
      });
    }
    if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingSms))) {
      throw new ForbiddenException("Your plan doesn't include SMS messaging.");
    }
    if (!this.sms.isConfigured()) {
      throw new ForbiddenException('SMS sending is not available right now.');
    }
    return this.prisma.automation.update({
      where: { id },
      data: { status: 'ACTIVE' },
    });
  }

  async pause(consumerId: number, id: number, permissions?: readonly string[]) {
    const automation = await this.get(consumerId, id);
    await this.assertCanSwitch(automation, permissions);
    return this.prisma.automation.update({
      where: { id },
      data: { status: 'PAUSED' },
    });
  }

  async occurrences(
    consumerId: number,
    id: number,
    query: { status?: string; cursor?: number; limit?: number } = {},
  ) {
    await this.get(consumerId, id);
    const limit = Math.min(query.limit ?? 50, 200);
    const rows = await this.prisma.automationOccurrence.findMany({
      where: {
        consumer_id: consumerId,
        automation_id: id,
        ...(query.status && { status: query.status as never }),
        ...(query.cursor !== undefined && { id: { lt: BigInt(query.cursor) } }),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { customer: { select: { name: true, phone: true } } },
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => ({
        id: Number(row.id),
        customer_id: row.customer_id,
        customer_name: row.customer.name,
        phone: row.customer.phone,
        key: row.occurrence_key,
        status: row.status,
        detail: row.detail,
        due_at: row.due_at,
        processed_at: row.processed_at,
      })),
      next_cursor:
        rows.length > limit ? Number(page[page.length - 1].id) : null,
    };
  }

  private toInput(row: Automation): AutomationInput {
    return {
      name: row.name,
      trigger: row.trigger,
      params: row.params,
      delay_minutes: row.delay_minutes,
      window_start: row.window_start,
      window_end: row.window_end,
      body: row.body,
      channel: row.channel,
      subject: row.subject,
      template_id: row.template_id,
      segment_id: row.segment_id,
      sender_id: row.sender_id,
      promotion_id: row.promotion_id,
      unique_codes: row.unique_codes,
      offer_url: row.offer_url,
      opt_out_link: row.opt_out_link,
    };
  }

  private data(input: AutomationInput) {
    return {
      name: input.name.trim(),
      trigger: input.trigger,
      params: input.params as Prisma.InputJsonValue,
      delay_minutes: input.delay_minutes,
      window_start: input.window_start,
      window_end: input.window_end,
      body: input.body.trim(),
      channel: input.channel,
      subject: input.subject,
      template_id: input.template_id,
      segment_id: input.segment_id,
      sender_id: input.sender_id,
      promotion_id: input.promotion_id,
      unique_codes: input.unique_codes,
      offer_url: input.offer_url,
      opt_out_link: input.opt_out_link,
    };
  }

  private async normalise(
    consumerId: number,
    draft: Partial<AutomationInput> & {
      name: string;
      trigger: AutomationTrigger;
    },
  ): Promise<AutomationInput> {
    let body = draft.body;
    if (draft.template_id) {
      const template = await this.prisma.messageTemplate.findFirst({
        where: { id: draft.template_id, consumer_id: consumerId },
      });
      if (!template) throw new NotFoundException('Template not found.');
      if (body === undefined || !body.trim()) body = template.body;
    }
    const { params, problems } = parseTriggerParams(
      draft.trigger,
      draft.params,
    );
    const input: AutomationInput = {
      name: draft.name,
      trigger: draft.trigger,
      params: params ?? {},
      delay_minutes: draft.delay_minutes ?? 0,
      window_start: draft.window_start ?? null,
      window_end: draft.window_end ?? null,
      body: body ?? '',
      channel: draft.channel ?? 'SMS',
      subject: draft.subject?.trim() || null,
      template_id: draft.template_id ?? null,
      segment_id: draft.segment_id ?? null,
      sender_id: draft.sender_id?.trim() || null,
      promotion_id: draft.promotion_id ?? null,
      unique_codes: draft.unique_codes ?? false,
      offer_url: draft.offer_url?.trim() || null,
      opt_out_link: draft.opt_out_link ?? false,
    };
    if (!input.name.trim()) problems.push('Give the automation a name.');
    if (
      !Number.isInteger(input.delay_minutes) ||
      input.delay_minutes < 0 ||
      input.delay_minutes > 525_600
    ) {
      problems.push('The delay must be 0 minutes to 365 days.');
    }
    if (
      input.window_start &&
      input.window_end &&
      input.window_end < input.window_start
    ) {
      problems.push('The last day is before the first day.');
    }
    if (isTransactionalTrigger(input.trigger)) {
      // PLAN 22.4: marketing never rides the transactional route
      if (
        input.promotion_id !== null ||
        input.unique_codes ||
        input.offer_url ||
        input.opt_out_link
      ) {
        problems.push(
          'This kind of message is about the customer’s own order or balance, so it cannot carry an offer, a code or a link.',
        );
      }
      input.promotion_id = null;
      input.unique_codes = false;
      input.offer_url = null;
      input.opt_out_link = false;
    }
    const email = input.channel === 'EMAIL';
    problems.push(
      ...validateMessageParts({
        ...input,
        max_length: email ? CAMPAIGN_EMAIL_BODY_MAX : undefined,
      }),
    );
    if (email) {
      const subject = input.subject ?? '';
      if (!subject) problems.push('Write the subject of the email.');
      if (subject.length > CAMPAIGN_SUBJECT_MAX) {
        problems.push(
          `The subject may be at most ${CAMPAIGN_SUBJECT_MAX} characters.`,
        );
      }
      if (/[\r\n]/.test(draft.subject ?? '')) {
        problems.push('The subject must be on one line.');
      }
      for (const name of extractVariables(subject)) {
        if (!SUBJECT_VARIABLES.includes(name)) {
          problems.push(
            `{${name}} cannot be used in the subject. Use {customer_name} or {shop_name}.`,
          );
        }
      }
      if (input.sender_id) {
        problems.push('An email automation has no SMS sender ID.');
      }
    } else if (input.subject) {
      problems.push('Only an email automation has a subject.');
    }
    if (problems.length) throw new BadRequestException(problems.join(' '));
    if (input.segment_id !== null) {
      await this.segments.get(consumerId, input.segment_id);
    }
    if (input.promotion_id !== null) {
      const promotion = await this.prisma.promotion.findFirst({
        where: { id: input.promotion_id, consumer_id: consumerId },
        select: { id: true },
      });
      if (!promotion) throw new NotFoundException('Promotion not found.');
    }
    return input;
  }
}
