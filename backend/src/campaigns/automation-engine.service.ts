import { Injectable } from '@nestjs/common';
import { Automation, AutomationTrigger, Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { FeatureService } from '../common/features/feature.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { SmsService } from '../sms/sms.service';
import {
  CATCH_UP_DAYS,
  DAILY_TRIGGERS,
  insideAutomationWindow,
  isTransactionalTrigger,
  occurrenceKey,
  TriggerParams,
} from './automation-rules';
import {
  CampaignMessengerService,
  EmailSpec,
  MessageSpec,
} from './campaign-messenger.service';
import { CampaignSettingsService } from './campaign-settings.service';
import {
  addDhakaDays,
  dhakaDay,
  dhakaParts,
  insideWindow,
  windowEnd,
} from './dhaka-time';
import { EmailAllowanceService } from './email-allowance.service';
import { looksLikeEmail } from './campaign-email';
import { SegmentFilter } from './segment-filter';
import { SegmentService } from './segment.service';

const DAY = 86_400_000;
const CLAIM_TIMEOUT_MS = 10 * 60_000;

/** A customer's phone is a Bangladeshi mobile (the same shape `normalizeBdMobile` accepts) */
const VALID_PHONE = Prisma.sql`regexp_replace(c.phone, '[^0-9]', '', 'g') ~ '^(88)?01[3-9][0-9]{8}$'`;

/** A customer's email is a plausible address (the same shape the email campaign audience uses) */
const VALID_EMAIL = Prisma.sql`c.email IS NOT NULL AND lower(btrim(c.email)) ~ '^[^[:space:]@<>"]+@[^[:space:]@<>"]+[.][^[:space:]@<>"]{2,}$'`;

const COUNTED = Prisma.sql`s.deleted_at IS NULL AND s.sale_type = 'sale' AND (s.stock_mode = 'LEGACY_DEDUCTED' OR s.confirmed_at IS NOT NULL)`;

const STATS = Prisma.sql`LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS orders, MIN(s.sale_date) AS first_at, MAX(s.sale_date) AS last_at
      FROM sales s WHERE s.customer_id = c.id AND ${COUNTED}
  ) st ON TRUE
  LEFT JOIN customer_rewards_points rp ON rp.customer_id = c.id`;

/**
 * Fires automations (PLAN 23.2). Events (a sale, an order status) arrive from the outbox; date-based triggers are found by a
 * daily scan per shop. Both only write a row in `automation_occurrences` that is unique per (automation, customer, key), so a
 * repeated event or a second scan adds nothing. `processDue` then sends the rows whose delay has passed.
 */
@Injectable()
export class AutomationEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: CampaignSettingsService,
    private readonly segments: SegmentService,
    private readonly messenger: CampaignMessengerService,
    private readonly features: FeatureService,
    private readonly sms: SmsService,
    private readonly allowances: EmailAllowanceService,
  ) {}

  /** An event from the outbox. Events no automation listens to do nothing. */
  async onEvent(
    consumerId: number,
    eventType: string,
    payload: Record<string, unknown>,
    now: Date = new Date(),
  ): Promise<{ queued: number }> {
    let trigger: AutomationTrigger;
    let key: string;
    const saleId = Number(payload.sale_id);
    if (eventType === 'sale.created') {
      trigger = 'AFTER_SALE';
      key = occurrenceKey.sale(saleId);
    } else if (eventType === 'online_order.status_changed') {
      trigger = 'ORDER_STATUS';
      key = occurrenceKey.order(saleId, String(payload.to_status));
    } else {
      return { queued: 0 };
    }
    if (!Number.isInteger(saleId)) return { queued: 0 };
    const automations = await this.prisma.automation.findMany({
      where: { consumer_id: consumerId, status: 'ACTIVE', trigger },
    });
    if (!automations.length) return { queued: 0 };
    const sale = await this.prisma.sale.findFirst({
      where: {
        id: saleId,
        consumer_id: consumerId,
        deleted_at: null,
        sale_type: 'sale',
      },
      select: { customer_id: true },
    });
    if (!sale?.customer_id) return { queued: 0 };
    const today = dhakaDay(now);
    let queued = 0;
    for (const automation of automations) {
      const params = automation.params as TriggerParams;
      if (
        trigger === 'ORDER_STATUS' &&
        params.to_status !== payload.to_status
      ) {
        continue;
      }
      if (!this.inWindow(automation, today)) continue;
      const made = await this.prisma.automationOccurrence.createMany({
        data: [
          {
            consumer_id: consumerId,
            automation_id: automation.id,
            customer_id: sale.customer_id,
            occurrence_key: key,
            due_at: new Date(now.getTime() + automation.delay_minutes * 60_000),
          },
        ],
        skipDuplicates: true,
      });
      queued += made.count;
    }
    return { queued };
  }

  /** Shops whose daily scan is due now: it has not run today and the shop's chosen time has come */
  async scanDueShops(
    now: Date = new Date(),
  ): Promise<{ shops: number; queued: number }> {
    const shops = await this.prisma.automation.findMany({
      where: { status: 'ACTIVE', trigger: { in: [...DAILY_TRIGGERS] } },
      select: { consumer_id: true },
      distinct: ['consumer_id'],
    });
    const today = dhakaDay(now);
    let ran = 0;
    let queued = 0;
    for (const { consumer_id } of shops) {
      const settings = await this.settings.get(consumer_id);
      if (dhakaParts(now).minute < settings.automation_minute) continue;
      // Claim today's scan: the first worker to flip the day runs it
      const claimed = await this.prisma.$executeRaw`
        INSERT INTO campaign_settings (consumer_id, last_scan_day, updated_at)
        VALUES (${consumer_id}, ${today}::date, now())
        ON CONFLICT (consumer_id) DO UPDATE SET last_scan_day = ${today}::date, updated_at = now()
        WHERE campaign_settings.last_scan_day IS NULL OR campaign_settings.last_scan_day < ${today}::date`;
      if (!claimed) continue;
      ran += 1;
      queued += (await this.scan(consumer_id, now)).queued;
    }
    return { shops: ran, queued };
  }

  /** Finds the customers whose date has come for each active date-based automation of the shop */
  async scan(
    consumerId: number,
    now: Date = new Date(),
  ): Promise<{ queued: number }> {
    const automations = await this.prisma.automation.findMany({
      where: {
        consumer_id: consumerId,
        status: 'ACTIVE',
        trigger: { in: [...DAILY_TRIGGERS] },
      },
    });
    const today = dhakaDay(now);
    let queued = 0;
    for (const automation of automations) {
      if (!this.inWindow(automation, today)) continue;
      queued += await this.scanOne(automation, now);
    }
    return { queued };
  }

  /**
   * Sends the occurrences whose time has come. Each is claimed first (so two workers never take the same one), then checked
   * again: the automation is still on, the window, the customer, the audience, quiet hours for promotional messages.
   */
  async processDue(now: Date = new Date(), limit = 100) {
    const claimed = await this.prisma.$queryRaw<{ id: bigint }[]>`
      UPDATE automation_occurrences SET processed_at = ${now}
       WHERE id IN (
         SELECT id FROM automation_occurrences
          WHERE status = 'PENDING' AND due_at <= ${now}
            AND (processed_at IS NULL OR processed_at < ${new Date(now.getTime() - CLAIM_TIMEOUT_MS)})
          ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    const result = { sent: 0, skipped: 0, deferred: 0 };
    for (const { id } of claimed) {
      const outcome = await this.handle(id, now);
      result[outcome] += 1;
    }
    return result;
  }

  // ---------------------------------------------------------------- inside

  private inWindow(automation: Automation, day: string): boolean {
    return insideAutomationWindow(
      day,
      automation.window_start ? dhakaDay(automation.window_start) : null,
      automation.window_end ? dhakaDay(automation.window_end) : null,
    );
  }

  private async scanOne(automation: Automation, now: Date): Promise<number> {
    const due = new Date(now.getTime() + automation.delay_minutes * 60_000);
    const params = automation.params as TriggerParams;
    const consumerId = automation.consumer_id;
    // The customer must be reachable on the automation's channel: a mobile number for SMS, an address for email (D-132)
    const reachable =
      automation.channel === 'EMAIL' ? VALID_EMAIL : VALID_PHONE;
    const insert = (key: Prisma.Sql, from: Prisma.Sql, where: Prisma.Sql) =>
      this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO automation_occurrences (consumer_id, automation_id, customer_id, occurrence_key, due_at)
        SELECT c.consumer_id, ${automation.id}, c.id, ${key}, ${due}
          FROM ${from}
         WHERE c.consumer_id = ${consumerId} AND ${reachable} AND ${where}
        ON CONFLICT (automation_id, customer_id, occurrence_key) DO NOTHING`);
    const from = Prisma.sql`customers c ${STATS}`;
    const lower = (days: number) =>
      new Date(now.getTime() - (days + CATCH_UP_DAYS) * DAY);
    const upper = (days: number) => new Date(now.getTime() - days * DAY);
    switch (automation.trigger) {
      case 'DAYS_SINCE_LAST_PURCHASE': {
        const days = params.days as number;
        return insert(
          Prisma.sql`'inactive:' || to_char(st.last_at + interval '6 hours', 'YYYY-MM-DD')`,
          from,
          Prisma.sql`st.last_at IS NOT NULL AND st.last_at <= ${upper(days)} AND st.last_at > ${lower(days)}`,
        );
      }
      case 'DAYS_AFTER_FIRST_PURCHASE': {
        const days = params.days as number;
        return insert(
          Prisma.sql`${occurrenceKey.first()}`,
          from,
          Prisma.sql`st.first_at IS NOT NULL AND st.first_at <= ${upper(days)} AND st.first_at > ${lower(days)}`,
        );
      }
      case 'BIRTHDAY': {
        const target = dhakaParts(addDhakaDays(now, params.before_days ?? 0));
        // A 29 February birthday is celebrated on 28 February in a year without one
        const leapYear =
          new Date(Date.UTC(target.year, 1, 29)).getUTCMonth() === 1;
        const matchDay =
          target.month === 2 && target.day === 28 && !leapYear
            ? Prisma.sql`(EXTRACT(DAY FROM c.birthday) IN (28, 29))`
            : Prisma.sql`EXTRACT(DAY FROM c.birthday) = ${target.day}`;
        return insert(
          Prisma.sql`${occurrenceKey.birthday(target.year)}`,
          from,
          Prisma.sql`c.birthday IS NOT NULL AND EXTRACT(MONTH FROM c.birthday) = ${target.month} AND ${matchDay}`,
        );
      }
      case 'POINTS_REACHED':
        return insert(
          Prisma.sql`'points:r' || COALESCE(rp.lifetime_redeemed, 0)`,
          from,
          Prisma.sql`rp.total_points >= ${params.points} AND rp.last_earned_at >= ${new Date(now.getTime() - CATCH_UP_DAYS * DAY)}`,
        );
      case 'DUE_REMINDER': {
        const days = params.days as number;
        return this.prisma.$executeRaw(Prisma.sql`
          INSERT INTO automation_occurrences (consumer_id, automation_id, customer_id, occurrence_key, due_at)
          SELECT c.consumer_id, ${automation.id}, c.id, 'due:' || s.id, ${due}
            FROM sales s JOIN customers c ON c.id = s.customer_id
           WHERE s.consumer_id = ${consumerId} AND c.consumer_id = ${consumerId} AND ${reachable}
             AND ${COUNTED} AND s.payment_status IN ('due', 'partial') AND s.total_amount > s.received_amount
             AND s.sale_date <= ${upper(days)} AND s.sale_date > ${lower(days)}
          ON CONFLICT (automation_id, customer_id, occurrence_key) DO NOTHING`);
      }
      case 'AFTER_SALE':
      case 'ORDER_STATUS':
        return 0;
    }
  }

  private async handle(
    id: bigint,
    now: Date,
  ): Promise<'sent' | 'skipped' | 'deferred'> {
    const occurrence = await this.prisma.automationOccurrence.findUniqueOrThrow(
      {
        where: { id },
        include: {
          automation: {
            include: {
              segment: true,
              consumer: { select: { company_name: true } },
            },
          },
        },
      },
    );
    const automation = occurrence.automation;
    const skip = async (detail: string) => {
      await this.prisma.automationOccurrence.update({
        where: { id },
        data: { status: 'SKIPPED', detail, processed_at: now },
      });
      return 'skipped' as const;
    };
    if (automation.status !== 'ACTIVE') return skip('The automation is off');
    if (!this.inWindow(automation, dhakaDay(now))) {
      return skip('Outside the automation’s dates');
    }
    if (automation.channel === 'EMAIL') {
      return this.handleEmail(id, occurrence, automation, now, skip);
    }
    if (!this.sms.isConfigured()) return skip('SMS sending is not available');
    if (
      !(await this.features.has(
        automation.consumer_id,
        FEATURE_KEYS.messagingSms,
      ))
    ) {
      return skip("The plan doesn't include SMS messaging");
    }
    const transactional = isTransactionalTrigger(automation.trigger);
    if (!transactional) {
      const settings = await this.settings.get(automation.consumer_id);
      if (
        insideWindow(
          dhakaParts(now).minute,
          settings.quiet_start_minute,
          settings.quiet_end_minute,
        )
      ) {
        await this.prisma.automationOccurrence.update({
          where: { id },
          data: {
            due_at: windowEnd(now, settings.quiet_end_minute as number),
            processed_at: null,
          },
        });
        return 'deferred';
      }
    }
    const person = await this.segments.person(
      automation.consumer_id,
      occurrence.customer_id,
    );
    const phone = person ? normalizeBdMobile(person.phone) : null;
    if (!person || !phone) {
      return skip('The customer has no valid mobile number');
    }
    if (automation.segment) {
      const filter = automation.segment.filter as unknown as SegmentFilter;
      if (
        !(await this.segments.matches(
          automation.consumer_id,
          filter,
          person.customer_id as number,
          now,
        ))
      ) {
        return skip('The customer is not in the audience');
      }
    }
    const spec: MessageSpec = {
      consumerId: automation.consumer_id,
      shopName: automation.consumer.company_name,
      body: automation.body,
      senderId: automation.sender_id,
      type: transactional ? 'T' : 'P',
      purpose: 'automation',
      automationId: automation.id,
      promotionId: automation.promotion_id,
      uniqueCodes: automation.unique_codes,
      offerUrl: automation.offer_url,
      optOutLink: automation.opt_out_link,
    };
    const result = await this.messenger.send(
      spec,
      {
        customerId: person.customer_id,
        name: person.name,
        phone,
        points: person.points,
        due: person.due,
        lastPurchase: person.last_purchase,
      },
      `automation:${automation.id}:${occurrence.customer_id}:${occurrence.occurrence_key}`,
      null,
    );
    if (result.status === 'blocked' || result.status === 'no_provider') {
      // Switched off for now: try again later instead of losing it
      await this.prisma.automationOccurrence.update({
        where: { id },
        data: {
          due_at: new Date(now.getTime() + 10 * 60_000),
          processed_at: null,
        },
      });
      return 'deferred';
    }
    const done = result.status === 'accepted' || result.status === 'duplicate';
    await this.prisma.automationOccurrence.update({
      where: { id },
      data: {
        status: done ? 'DONE' : 'SKIPPED',
        detail: done
          ? null
          : ((
              {
                opted_out: 'Not sent: the customer opted out',
                capped: 'Not sent: weekly limit reached',
                flagged: 'Held for review',
                no_balance: 'Not sent: no balance',
                invalid_number: 'Not a valid mobile number',
                sender_not_allowed: 'The sender ID is not allowed',
                no_sender: 'No sender ID is set up',
              } as Record<string, string>
            )[result.status] ?? result.status),
        sms_message_id: 'messageId' in result ? BigInt(result.messageId) : null,
        processed_at: now,
      },
    });
    return done ? 'sent' : 'skipped';
  }

  /**
   * An email automation's firing (D-132). The checks are the SMS ones with email's own: the plan's email feature, the monthly
   * allowance as a hard stop (nothing is sent once it is used up; the firing is skipped and says why), quiet hours for
   * promotional triggers, a valid address, the audience, and the shop's email opt-out list and the platform suppression list
   * (inside `sendEmail`). Every mail carries the unsubscribe link and the one-click headers.
   */
  private async handleEmail(
    id: bigint,
    occurrence: { customer_id: number; occurrence_key: string },
    automation: Automation & {
      segment: { filter: unknown } | null;
      consumer: { company_name: string };
    },
    now: Date,
    skip: (detail: string) => Promise<'skipped'>,
  ): Promise<'sent' | 'skipped' | 'deferred'> {
    const consumerId = automation.consumer_id;
    if (!(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))) {
      return skip("The plan doesn't include email messaging");
    }
    const transactional = isTransactionalTrigger(automation.trigger);
    if (!transactional) {
      const settings = await this.settings.get(consumerId);
      if (
        insideWindow(
          dhakaParts(now).minute,
          settings.quiet_start_minute,
          settings.quiet_end_minute,
        )
      ) {
        await this.prisma.automationOccurrence.update({
          where: { id },
          data: {
            due_at: windowEnd(now, settings.quiet_end_minute as number),
            processed_at: null,
          },
        });
        return 'deferred';
      }
    }
    const allowance = await this.allowances.status(consumerId, now);
    if (allowance.remaining !== null && allowance.remaining <= 0) {
      return skip(`Not sent: ${this.allowances.usedUpMessage(allowance)}`);
    }
    const person = await this.segments.person(
      consumerId,
      occurrence.customer_id,
    );
    const customer = await this.prisma.customer.findFirst({
      where: { id: occurrence.customer_id, consumer_id: consumerId },
      select: { email: true },
    });
    const email = customer?.email?.trim().toLowerCase() ?? '';
    if (!person || !email || !looksLikeEmail(email)) {
      return skip('The customer has no valid email address');
    }
    if (automation.segment) {
      const filter = automation.segment.filter as SegmentFilter;
      if (
        !(await this.segments.matches(
          consumerId,
          filter,
          person.customer_id as number,
          now,
        ))
      ) {
        return skip('The customer is not in the audience');
      }
    }
    const shop = await this.prisma.consumer.findUniqueOrThrow({
      where: { id: consumerId },
      select: { email: true },
    });
    const spec: EmailSpec = {
      consumerId,
      shopName: automation.consumer.company_name,
      shopEmail: shop.email,
      subject: automation.subject ?? '',
      body: automation.body,
      automationId: automation.id,
      automationOccurrenceId: id,
      promotionId: automation.promotion_id,
      uniqueCodes: automation.unique_codes,
      offerUrl: automation.offer_url,
    };
    const result = await this.messenger.sendEmail(
      spec,
      {
        customerId: person.customer_id,
        name: person.name,
        phone: normalizeBdMobile(person.phone) ?? person.phone,
        points: person.points,
        due: person.due,
        lastPurchase: person.last_purchase,
        email,
      },
      `automation-email:${automation.id}:${occurrence.customer_id}:${occurrence.occurrence_key}`,
      null,
    );
    if (result.status === 'no_provider') {
      // Switched off for now: try again later instead of losing it
      await this.prisma.automationOccurrence.update({
        where: { id },
        data: {
          due_at: new Date(now.getTime() + 10 * 60_000),
          processed_at: null,
        },
      });
      return 'deferred';
    }
    const done = result.status === 'queued' || result.status === 'sent';
    await this.prisma.automationOccurrence.update({
      where: { id },
      data: {
        status: done ? 'DONE' : 'SKIPPED',
        detail: done
          ? null
          : ((
              {
                opted_out: 'Not sent: the customer unsubscribed',
                suppressed:
                  'Not sent: this address bounced or complained before',
                invalid_email: 'The customer has no valid email address',
              } as Record<string, string>
            )[result.status] ?? result.status),
        email_handed_at: done ? now : null,
        processed_at: now,
      },
    });
    return done ? 'sent' : 'skipped';
  }
}
