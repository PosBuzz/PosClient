import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { loadEffectiveFeatures } from '../common/features/entitlements';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../email/email.service';
import { renderEmail } from '../email/templates/layout';
import { PrismaService } from '../prisma/prisma.service';
import { SmsComplianceService } from '../sms/sms-compliance.service';
import { normalizeBdMobile } from '../sms/sms-phone';
import { SmsService } from '../sms/sms.service';
import { decideInvoice, EffectiveInvoiceSettings } from './invoice-rules';
import { InvoiceSettingsService } from './invoice-settings.service';
import {
  DEFAULT_INVOICE_TEMPLATE,
  INVOICE_UPDATED_TEMPLATE,
  renderInvoiceTemplate,
} from './invoice-template';
import { generateInvoiceToken, invoiceExpiry } from './invoice-token';

/** What happened to one channel of one invoice */
export type ChannelResult =
  | 'queued'
  | 'sent'
  | 'duplicate'
  | 'no_balance'
  | 'opted_out'
  | 'invalid_number'
  | 'not_available'
  | 'blocked'
  | 'suppressed'
  | 'skipped';

export interface InvoiceDispatchResult {
  /** Why nothing was attempted at all (a setting, the sale is gone, a return the shop does not message about) */
  skipped: string | null;
  sms: ChannelResult | null;
  email: ChannelResult | null;
  /** The sale's invoice link, when one was made */
  link: string | null;
}

type Mode =
  | { kind: 'created' }
  | { kind: 'return'; returnId: number }
  /** A person pressed "Resend invoice": settings that switch invoices off do not apply, the key comes from the screen */
  | { kind: 'resend'; key: string };

const nothing = (skipped: string): InvoiceDispatchResult => ({
  skipped,
  sms: null,
  email: null,
  link: null,
});

/** `Tk 1,234.50`: the taka sign is not a GSM character and would turn a one-segment message into a Bangla-sized one */
export const formatInvoiceTotal = (amount: Prisma.Decimal | number | string) =>
  `Tk ${Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const fromAddress = (configured: string, shop: string) => {
  const address = /<([^>]+)>/.exec(configured)?.[1] ?? configured;
  const name = shop.replace(/["<>\r\n]/g, '').trim();
  return name ? `"${name}" <${address}>` : configured;
};

/**
 * Sends the digital invoice (PLAN section 24): checks the shop's settings, the balance and the opt-out list, makes the
 * unguessable link and sends on the transactional route. Safe to run twice for one sale: the SMS goes through
 * `invoice:<sale_id>:sms` (a unique key in the message log) and the mail through a claim row.
 */
@Injectable()
export class InvoiceDispatchService {
  private readonly logger = new Logger(InvoiceDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly settings: InvoiceSettingsService,
    private readonly sms: SmsService,
    private readonly email: EmailService,
    private readonly compliance: SmsComplianceService,
  ) {}

  onSaleCreated(consumerId: number, saleId: number) {
    return this.dispatch(consumerId, saleId, { kind: 'created' });
  }

  onSaleReturned(consumerId: number, saleId: number, returnId: number) {
    return this.dispatch(consumerId, saleId, { kind: 'return', returnId });
  }

  resend(consumerId: number, saleId: number, key: string) {
    return this.dispatch(consumerId, saleId, { kind: 'resend', key });
  }

  /** The link of a sale, made on first use. One per sale; the token is random and stays the same for every later message. */
  async ensureLink(consumerId: number, saleId: number) {
    const existing = await this.prisma.invoiceLink.findUnique({
      where: { sale_id: saleId },
    });
    if (existing) return existing;
    const now = new Date();
    try {
      return await this.prisma.invoiceLink.create({
        data: {
          consumer_id: consumerId,
          sale_id: saleId,
          token: generateInvoiceToken(),
          expires_at: invoiceExpiry(now),
        },
      });
    } catch (error) {
      // Two events for one sale at once: the second finds the first one's link
      const winner = await this.prisma.invoiceLink.findUnique({
        where: { sale_id: saleId },
      });
      if (winner) return winner;
      throw error;
    }
  }

  linkUrl(token: string) {
    return `${this.config.invoiceBaseUrl}/i/${token}`;
  }

  private async dispatch(
    consumerId: number,
    saleId: number,
    mode: Mode,
  ): Promise<InvoiceDispatchResult> {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id: saleId,
        consumer_id: consumerId,
        sale_type: 'sale',
        deleted_at: null,
      },
      select: {
        id: true,
        sale_number: true,
        branch_id: true,
        customer_id: true,
        customer_name: true,
        customer_phone: true,
        customer_email: true,
        total_amount: true,
        customer: { select: { name: true, phone: true, email: true } },
        consumer: { select: { company_name: true, email: true } },
      },
    });
    if (!sale) return nothing('sale_missing');

    const settings = await this.settings.effective(consumerId);
    if (mode.kind === 'return' && !settings.sendOnReturn) {
      return nothing('return_updates_off');
    }

    const phoneRaw = sale.customer?.phone || sale.customer_phone || '';
    const phone = phoneRaw ? normalizeBdMobile(phoneRaw) : null;
    const emailTo = (sale.customer?.email || sale.customer_email || '').trim();

    const [balance, features] = await Promise.all([
      this.prisma.creditBalance.findUnique({
        where: {
          consumer_id_channel: { consumer_id: consumerId, channel: 'SMS' },
        },
        select: { balance_poisha: true },
      }),
      loadEffectiveFeatures(this.prisma, consumerId),
    ]);
    const manual = mode.kind === 'resend';
    const forced: EffectiveInvoiceSettings = manual
      ? {
          ...settings,
          enabled: true,
          excludeWalkIn: false,
          disabledBranchIds: [],
        }
      : settings;
    const decision = decideInvoice({
      settings: forced,
      branchId: sale.branch_id,
      hasCustomer: Boolean(
        sale.customer_id || sale.customer?.name || sale.customer_name,
      ),
      hasPhone: Boolean(phoneRaw),
      hasEmail: emailTo !== '',
      hasBalance: (balance?.balance_poisha ?? 0) > 0,
      smsFeature: features.has(FEATURE_KEYS.messagingSms),
      emailFeature: features.has(FEATURE_KEYS.messagingEmail),
    });
    if (!decision.sms && !decision.email) {
      return nothing(decision.skip ?? 'nothing_to_send_to');
    }

    const link = await this.ensureLink(consumerId, sale.id);
    if (mode.kind === 'return' && link.revoked_at) {
      return nothing('link_revoked');
    }
    const url = this.linkUrl(link.token);
    const shop = sale.consumer.company_name;
    const values = {
      shop,
      link: url,
      number: sale.sale_number,
      total: formatInvoiceTotal(sale.total_amount),
    };
    const template =
      mode.kind === 'return'
        ? INVOICE_UPDATED_TEMPLATE
        : (settings.template ?? DEFAULT_INVOICE_TEMPLATE);
    const text = renderInvoiceTemplate(template, values);
    const keyBase =
      mode.kind === 'return'
        ? `invoice:${sale.id}:return:${mode.returnId}`
        : mode.kind === 'resend'
          ? `invoice:${sale.id}:resend:${mode.key}`
          : `invoice:${sale.id}`;

    const result: InvoiceDispatchResult = {
      skipped: null,
      sms: null,
      email: null,
      link: url,
    };
    if (decision.sms) {
      result.sms = await this.sendSms(
        consumerId,
        phone,
        text,
        `${keyBase}:sms`,
        settings.senderId,
      );
    }
    if (decision.email) {
      result.email = await this.sendEmail({
        consumerId,
        saleId: sale.id,
        to: emailTo,
        key: `${keyBase}:email`,
        shop,
        shopEmail: sale.consumer.email,
        number: sale.sale_number,
        total: values.total,
        url,
        updated: mode.kind === 'return',
      });
    }
    return result;
  }

  private async sendSms(
    consumerId: number,
    phone: string | null,
    body: string,
    key: string,
    senderId: string | null,
  ): Promise<ChannelResult> {
    if (!phone) return 'invalid_number';
    // A customer who opted out of this shop's messages is not messaged, invoice or not
    if (await this.compliance.isOptedOut(consumerId, phone)) {
      return 'opted_out';
    }
    const outcome = await this.sms.send({
      consumerId,
      to: phone,
      body,
      type: 'T',
      idempotencyKey: key,
      senderId: senderId ?? undefined,
      purpose: 'invoice',
    });
    switch (outcome.status) {
      case 'accepted':
        return outcome.messageStatus === 'QUEUED' ? 'queued' : 'sent';
      case 'duplicate':
        return 'duplicate';
      case 'no_balance':
        return 'no_balance';
      case 'invalid_number':
        return 'invalid_number';
      case 'blocked':
        return 'blocked';
      case 'opted_out':
        return 'opted_out';
      case 'no_provider':
      case 'no_sender':
      case 'sender_not_allowed':
      case 'capped':
      case 'flagged':
        // Nothing went out and nothing was charged (a shop without a sender ID, no provider)
        this.logger.warn(`Invoice SMS ${key} not sent: ${outcome.status}`);
        return 'not_available';
    }
  }

  private async sendEmail(input: {
    consumerId: number;
    saleId: number;
    to: string;
    key: string;
    shop: string;
    shopEmail: string;
    number: string;
    total: string;
    url: string;
    updated: boolean;
  }): Promise<ChannelResult> {
    // Claim first: a repeated event or a queue retry finds the row and sends nothing
    const claim = await this.prisma.invoiceDelivery.createMany({
      data: [
        {
          consumer_id: input.consumerId,
          sale_id: input.saleId,
          idempotency_key: input.key,
          channel: 'EMAIL',
        },
      ],
      skipDuplicates: true,
    });
    if (claim.count === 0) return 'duplicate';
    const rendered = renderEmail({
      subject: input.updated
        ? `${input.shop}: invoice ${input.number} was updated`
        : `Your invoice from ${input.shop}`,
      heading: input.updated
        ? `Invoice ${input.number} was updated`
        : `Thanks for shopping at ${input.shop}`,
      paragraphs: [
        input.updated
          ? `Your invoice ${input.number} changed after a return or exchange. The page shows the latest version.`
          : `Your invoice ${input.number} for ${input.total} is ready.`,
      ],
      action: { label: 'View your invoice', url: input.url },
      footer: `This invoice link stays valid for two years. Sent for ${input.shop} through PosBuzz.`,
    });
    try {
      const outcome = await this.email.send(
        {
          to: input.to,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          from: fromAddress(this.config.emailFrom, input.shop),
          replyTo: input.shopEmail || undefined,
          kind: 'invoice',
          stream: 'transactional',
        },
        { idempotencyKey: input.key },
      );
      if (outcome.status === 'suppressed' || outcome.status === 'no_provider') {
        await this.release(input.key);
        return outcome.status === 'suppressed' ? 'suppressed' : 'not_available';
      }
      return outcome.status === 'queued' ? 'queued' : 'sent';
    } catch (error) {
      await this.release(input.key);
      throw error;
    }
  }

  private async release(key: string) {
    await this.prisma.invoiceDelivery.deleteMany({
      where: { idempotency_key: key },
    });
  }
}
