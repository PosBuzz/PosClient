import { Injectable } from '@nestjs/common';
import { Prisma, SmsMessageStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SmsCreditService } from '../sms/sms-credit.service';
import { SmsService } from '../sms/sms.service';
import {
  extractVariables,
  renderTemplate,
  TemplateValues,
  withOptOutLine,
} from './campaign-template';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../email/email.service';
import { EmailOptOutService } from './email-opt-out.service';
import {
  fromWithShopName,
  looksLikeEmail,
  renderCampaignEmail,
  unsubscribeHeaders,
} from './campaign-email';
import { PromoCodeService } from './promo-code.service';
import { ShortLinkService } from './short-link.service';

export interface MessageSpec {
  consumerId: number;
  shopName: string;
  body: string;
  senderId?: string | null;
  /** `T` only for automations that answer the customer's own activity (PLAN 22.4); campaigns are always `P` */
  type: 'P' | 'T';
  purpose: 'campaign' | 'automation';
  campaignId?: number;
  automationId?: number;
  promotionId?: number | null;
  uniqueCodes: boolean;
  offerUrl?: string | null;
  optOutLink: boolean;
}

export interface EmailSpec {
  consumerId: number;
  shopName: string;
  /** The shop's own address: the Reply-To of every campaign email */
  shopEmail: string;
  subject: string;
  body: string;
  /** A campaign email has `campaignId`, an automation email (D-132) `automationId` and the firing's id */
  campaignId?: number;
  automationId?: number;
  automationOccurrenceId?: bigint;
  promotionId?: number | null;
  uniqueCodes: boolean;
  offerUrl?: string | null;
}

export type EmailSendResult =
  | { status: 'queued' | 'sent' }
  | { status: 'opted_out' | 'suppressed' | 'invalid_email' | 'no_provider' };

export interface Person {
  customerId: number | null;
  name: string | null;
  /** Normalised `8801XXXXXXXXX` */
  phone: string;
  points: number;
  due: number;
  lastPurchase: Date | null;
}

export type SendResult =
  | {
      status: 'accepted' | 'duplicate';
      messageId: string;
      messageStatus: SmsMessageStatus;
    }
  | {
      status: 'opted_out' | 'capped' | 'flagged';
      messageId: string;
      messageStatus: SmsMessageStatus;
    }
  | { status: 'no_balance'; messageId: string }
  | {
      status:
        | 'invalid_number'
        | 'blocked'
        | 'no_provider'
        | 'sender_not_allowed'
        | 'no_sender';
    };

const dateText = (date: Date | null) =>
  date
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Dhaka',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(date)
    : '';

/**
 * Turns one campaign or automation message into one SMS for one person (PLAN 23.3, 23.4): the person's own promo code, tracked
 * links and variables, then the normal send pipeline (balance, opt-outs, weekly cap, content check, kill switches).
 * Codes and links are reused when the same recipient is handled again, so a retry never makes a second code.
 */
@Injectable()
export class CampaignMessengerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
    private readonly credit: SmsCreditService,
    private readonly codes: PromoCodeService,
    private readonly links: ShortLinkService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
    private readonly emailOptOuts: EmailOptOutService,
  ) {}

  /**
   * One campaign email for one person (D-112): their own code and links, a visible unsubscribe link and the one-click headers,
   * the shop's name as the display name and the shop's address as Reply-To, on the `campaign` stream (its own queue and tag, so a
   * complaint about a campaign never touches a sign-in code). Opted-out and suppressed addresses are never mailed.
   */
  async sendEmail(
    spec: EmailSpec,
    person: Person & { email: string },
    idempotencyKey: string,
    recipientId: bigint | null,
  ): Promise<EmailSendResult> {
    if (!looksLikeEmail(person.email)) return { status: 'invalid_email' };
    if (await this.emailOptOuts.isOptedOut(spec.consumerId, person.email)) {
      return { status: 'opted_out' };
    }
    const used = [
      ...extractVariables(spec.body),
      ...extractVariables(spec.subject),
    ];
    const owner = {
      consumerId: spec.consumerId,
      campaignId: spec.campaignId ?? null,
      automationId: spec.automationId ?? null,
      recipientId,
      customerId: person.customerId,
      phone: person.phone,
    };
    const values: TemplateValues = {
      customer_name: person.name,
      shop_name: spec.shopName,
      points: String(person.points),
      due_amount: String(Math.max(0, Math.round(person.due))),
      last_purchase_date: dateText(person.lastPurchase),
    };
    let code: string | null = null;
    if (used.includes('coupon_code') && spec.uniqueCodes && spec.promotionId) {
      code = await this.codeFor(
        {
          consumerId: spec.consumerId,
          campaignId: spec.campaignId,
          automationId: spec.automationId,
          promotionId: spec.promotionId,
        },
        person,
      );
      values.coupon_code = code;
    }
    if (used.includes('offer_link') && spec.offerUrl) {
      values.offer_link = await this.reuseOrCreate(owner, 'OFFER', () =>
        this.links.createOffer(
          this.prisma,
          owner,
          spec.offerUrl as string,
          code,
        ),
      );
    }
    // Always: a campaign email carries an unsubscribe link, even when the text never mentions it
    const unsubscribeUrl = await this.reuseOrCreate(
      { ...owner, email: person.email },
      'UNSUBSCRIBE',
      () =>
        this.links.createUnsubscribe(this.prisma, {
          ...owner,
          email: person.email,
        }),
    );
    values.unsubscribe_link = unsubscribeUrl;
    const token = unsubscribeUrl.slice(unsubscribeUrl.lastIndexOf('/') + 1);
    const rendered = renderCampaignEmail({
      subject: renderTemplate(spec.subject, values).replace(/\s+/g, ' ').trim(),
      shop: spec.shopName,
      body: renderTemplate(spec.body, values),
      unsubscribeUrl,
    });
    const outcome = await this.email.send(
      {
        to: person.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        from: fromWithShopName(this.config.emailFrom, spec.shopName),
        replyTo: spec.shopEmail || undefined,
        kind: 'campaign',
        stream: 'campaign',
        headers: unsubscribeHeaders(
          `${this.config.publicApiUrl}/api/v1/public/c/${token}/unsubscribe`,
        ),
        context: {
          consumerId: spec.consumerId,
          campaignId: spec.campaignId,
          recipientId: recipientId === null ? undefined : String(recipientId),
          automationId: spec.automationId,
          automationOccurrenceId:
            spec.automationOccurrenceId === undefined
              ? undefined
              : String(spec.automationOccurrenceId),
        },
      },
      { idempotencyKey },
    );
    if (outcome.status === 'suppressed') return { status: 'suppressed' };
    if (outcome.status === 'no_provider') return { status: 'no_provider' };
    return { status: outcome.status === 'queued' ? 'queued' : 'sent' };
  }

  async send(
    spec: MessageSpec,
    person: Person,
    idempotencyKey: string,
    recipientId: bigint | null,
  ): Promise<SendResult> {
    const used = extractVariables(spec.body);
    const owner = {
      consumerId: spec.consumerId,
      campaignId: spec.campaignId ?? null,
      automationId: spec.automationId ?? null,
      recipientId,
      customerId: person.customerId,
      phone: person.phone,
    };
    const values: TemplateValues = {
      customer_name: person.name,
      shop_name: spec.shopName,
      points: String(person.points),
      due_amount: String(Math.max(0, Math.round(person.due))),
      last_purchase_date: dateText(person.lastPurchase),
    };
    // An unsubscribe link goes into promotional text only; a transactional message never asks the customer to opt out
    const wantsUnsub =
      spec.type === 'P' &&
      (spec.optOutLink || used.includes('unsubscribe_link'));
    let code: string | null = null;
    if (used.includes('coupon_code') && spec.uniqueCodes && spec.promotionId) {
      code = await this.codeFor(spec, person);
      values.coupon_code = code;
    }
    if (used.includes('offer_link') && spec.offerUrl) {
      values.offer_link = await this.reuseOrCreate(owner, 'OFFER', () =>
        this.links.createOffer(
          this.prisma,
          owner,
          spec.offerUrl as string,
          code,
        ),
      );
    }
    if (wantsUnsub) {
      values.unsubscribe_link = await this.reuseOrCreate(
        owner,
        'UNSUBSCRIBE',
        () => this.links.createUnsubscribe(this.prisma, owner),
      );
    }
    let text = renderTemplate(spec.body, values);
    if (
      spec.optOutLink &&
      spec.type === 'P' &&
      !used.includes('unsubscribe_link')
    ) {
      text = withOptOutLine(text, values.unsubscribe_link as string);
    }
    const outcome = await this.sms.send({
      consumerId: spec.consumerId,
      to: person.phone,
      body: text,
      type: spec.type,
      idempotencyKey,
      senderId: spec.senderId ?? undefined,
      purpose: spec.purpose,
    });
    if (outcome.status === 'no_balance') {
      return { status: 'no_balance', messageId: outcome.messageId };
    }
    if (
      outcome.status === 'accepted' ||
      outcome.status === 'duplicate' ||
      outcome.status === 'opted_out' ||
      outcome.status === 'capped' ||
      outcome.status === 'flagged'
    ) {
      return {
        status: outcome.status,
        messageId: outcome.messageId,
        messageStatus: outcome.messageStatus,
      };
    }
    return { status: outcome.status };
  }

  /**
   * Cancels the messages of a run that are still waiting in the queue and gives their reserved credit back (PLAN 23.5).
   * A message a worker already picked up is left alone. Returns how many were cancelled.
   */
  async cancelQueued(runId: number): Promise<number> {
    const rows = await this.prisma.campaignRecipient.findMany({
      where: { run_id: runId, sms_message_id: { not: null } },
      select: { id: true, sms_message_id: true },
    });
    let cancelled = 0;
    for (const row of rows) {
      const id = row.sms_message_id as bigint;
      const done = await this.prisma.$transaction(async (tx) => {
        const moved = await tx.smsMessage.updateMany({
          where: { id, status: 'QUEUED' },
          data: {
            status: 'BLOCKED',
            error: 'Cancelled: the campaign was cancelled',
          },
        });
        if (!moved.count) return false;
        const message = await tx.smsMessage.findUniqueOrThrow({
          where: { id },
        });
        if (message.reserved_poisha > 0) {
          await this.credit.release(tx, {
            consumerId: message.consumer_id,
            messageId: id,
            reservedPoisha: message.reserved_poisha,
          });
        }
        await tx.campaignRecipient.update({
          where: { id: row.id },
          data: { status: 'CANCELLED', error: 'Cancelled before it was sent' },
        });
        return true;
      });
      if (done) cancelled += 1;
    }
    return cancelled;
  }

  private async codeFor(
    spec: Pick<
      MessageSpec,
      'consumerId' | 'campaignId' | 'automationId' | 'promotionId'
    >,
    person: Person,
  ): Promise<string> {
    const existing = await this.prisma.promoCode.findFirst({
      where: {
        consumer_id: spec.consumerId,
        phone: person.phone,
        ...(spec.campaignId
          ? { campaign_id: spec.campaignId }
          : { automation_id: spec.automationId }),
        redeemed_count: 0,
        active: true,
      },
      orderBy: { id: 'desc' },
    });
    if (existing) return existing.code;
    const made = await this.codes.issueUnique(this.prisma, {
      consumerId: spec.consumerId,
      promotionId: spec.promotionId as number,
      campaignId: spec.campaignId,
      automationId: spec.automationId,
      customerId: person.customerId,
      phone: person.phone,
    });
    return made.code;
  }

  private async reuseOrCreate(
    owner: {
      consumerId: number;
      campaignId: number | null;
      automationId: number | null;
      recipientId: bigint | null;
      phone: string;
      email?: string;
    },
    kind: 'OFFER' | 'UNSUBSCRIBE',
    make: () => Promise<string>,
  ): Promise<string> {
    // A campaign recipient is one row per run, so its link is found again on a retry. Automations have no recipient row: they make a fresh link.
    if (owner.recipientId !== null) {
      const where: Prisma.ShortLinkWhereInput = {
        consumer_id: owner.consumerId,
        recipient_id: owner.recipientId,
        kind,
      };
      const found = await this.prisma.shortLink.findFirst({ where });
      if (found) return this.links.urlFor(found.token);
    }
    return make();
  }
}
