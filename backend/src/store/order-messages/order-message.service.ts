import { Injectable, Logger } from '@nestjs/common';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { errorMessage } from '../../common/utils/error.util';
import { ConfigService } from '../../config/config.service';
import { EmailService } from '../../email/email.service';
import { renderEmail } from '../../email/templates/layout';
import { PrismaService } from '../../prisma/prisma.service';
import { SmsComplianceService } from '../../sms/sms-compliance.service';
import { normalizeBdMobile } from '../../sms/sms-phone';
import { SmsService } from '../../sms/sms.service';
import {
  OrderLine,
  paidEmail,
  paidSms,
  placedEmail,
  placedSms,
} from './order-message-text';
import { asQty } from '../../common/utils/quantity';

/** What happened to one channel of one message */
export type OrderMessageResult =
  | 'queued'
  | 'sent'
  | 'duplicate'
  | 'no_balance'
  | 'opted_out'
  | 'invalid_number'
  | 'not_available'
  | 'blocked'
  | 'suppressed'
  | 'skipped'
  | 'failed';

export interface OrderMessageOutcome {
  /** Why nothing was attempted at all */
  skipped: string | null;
  sms: OrderMessageResult | null;
  email: OrderMessageResult | null;
}

type Kind = 'ORDER_PLACED' | 'PAYMENT_PAID';

const nothing = (skipped: string): OrderMessageOutcome => ({
  skipped,
  sms: null,
  email: null,
});

const fromAddress = (configured: string, shop: string) => {
  const address = /<([^>]+)>/.exec(configured)?.[1] ?? configured;
  const name = shop.replace(/["<>\r\n]/g, '').trim();
  return name ? `"${name}" <${address}>` : configured;
};

/**
 * The automatic messages of a web order (D-111): "order placed" for a cash-on-delivery order and "payment received" once a
 * payment is recorded on an order. Driven by the outbox events `online_order.placed` and `payment.paid`.
 *
 * - Off unless the shop switched the channel on (`store_message_settings`) and the plan has the feature (`messaging.sms`,
 *   `messaging.email`, and the Online Store itself).
 * - Exactly once per order, kind and channel: SMS through the message log's unique key, email through a claim row.
 * - Transactional route: the customer's own order triggers it, so the SMS goes on the `T` route like the invoice SMS. The shop's SMS
 *   balance (stop at zero), the opt-out list and the kill switches apply as for every SMS; a suppressed address gets no email.
 * - A failure here never touches the order: the event is handled after the order's transaction committed, and every
 *   problem ends in a result, never in a change to the order. A thrown error only makes the queue retry, which the keys make safe.
 */
@Injectable()
export class OrderMessageService {
  private readonly logger = new Logger(OrderMessageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly features: FeatureService,
    private readonly sms: SmsService,
    private readonly email: EmailService,
    private readonly compliance: SmsComplianceService,
  ) {}

  onOrderPlaced(consumerId: number, saleId: number) {
    return this.dispatch('ORDER_PLACED', consumerId, saleId, null);
  }

  onPaymentPaid(consumerId: number, saleId: number, paymentId: number) {
    return this.dispatch('PAYMENT_PAID', consumerId, saleId, paymentId);
  }

  private async dispatch(
    kind: Kind,
    consumerId: number,
    saleId: number,
    paymentId: number | null,
  ): Promise<OrderMessageOutcome> {
    const settings = await this.prisma.storeMessageSetting.findUnique({
      where: { consumer_id: consumerId },
    });
    const wantSms =
      kind === 'ORDER_PLACED' ? settings?.cod_sms : settings?.paid_sms;
    const wantEmail =
      kind === 'ORDER_PLACED' ? settings?.cod_email : settings?.paid_email;
    if (!wantSms && !wantEmail) return nothing('switched_off');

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
        total_amount: true,
        received_amount: true,
        cod_amount: true,
        online_order_status: true,
        customer_name: true,
        customer_phone: true,
        customer_email: true,
        customer: { select: { phone: true, email: true } },
        consumer: { select: { company_name: true, email: true } },
        online_order_meta: {
          select: { source: true, payment_method: true },
        },
        items: {
          orderBy: { id: 'asc' },
          select: {
            quantity: true,
            variant: {
              select: { name: true, product: { select: { name: true } } },
            },
          },
        },
      },
    });
    if (!sale) return nothing('order_missing');
    const meta = sale.online_order_meta;
    if (meta?.source !== 'WEB') return nothing('not_a_web_order');
    if (['CANCELLED', 'RETURNED'].includes(sale.online_order_status ?? '')) {
      return nothing('order_closed');
    }

    let payment: { amount: unknown; reference: string | null } | null = null;
    if (kind === 'ORDER_PLACED') {
      // Online and send-money orders are told when the money is verified, not when they are placed
      if (meta.payment_method !== 'COD') return nothing('not_cash_on_delivery');
    } else {
      payment = await this.prisma.salePayment.findFirst({
        where: { id: paymentId ?? -1, sale_id: saleId },
        select: { amount: true, reference: true },
      });
      if (!payment) return nothing('payment_missing');
    }

    const effective = await this.features.list(consumerId);
    const has = (key: string) =>
      effective.some((feature) => feature.key === key);
    if (!has(FEATURE_KEYS.onlineStore)) return nothing('no_online_store');
    const smsOn = Boolean(wantSms) && has(FEATURE_KEYS.messagingSms);
    const emailOn = Boolean(wantEmail) && has(FEATURE_KEYS.messagingEmail);
    if (!smsOn && !emailOn) return nothing('plan_lacks_feature');

    const shop = sale.consumer.company_name;
    const lines: OrderLine[] = sale.items.map((item) => ({
      name:
        item.variant.name && item.variant.name !== item.variant.product.name
          ? `${item.variant.product.name} ${item.variant.name}`
          : item.variant.product.name,
      quantity: asQty(item.quantity),
    }));
    const total = Number(sale.total_amount);
    const received = Number(sale.received_amount);
    const due = Math.max(0, Math.round((total - received) * 100) / 100);
    const codAmount = Number(sale.cod_amount);
    const text =
      kind === 'ORDER_PLACED'
        ? {
            sms: placedSms({
              shop,
              number: sale.sale_number,
              lines,
              total,
              payOnDelivery: codAmount > 0 ? codAmount : due,
            }),
            email: placedEmail({
              shop,
              number: sale.sale_number,
              lines,
              total,
              payOnDelivery: codAmount > 0 ? codAmount : due,
            }),
          }
        : {
            sms: paidSms({
              shop,
              number: sale.sale_number,
              amount: Number(payment?.amount),
              reference: payment?.reference ?? null,
              due,
            }),
            email: paidEmail({
              shop,
              number: sale.sale_number,
              amount: Number(payment?.amount),
              reference: payment?.reference ?? null,
              due,
            }),
          };

    const keyBase =
      kind === 'ORDER_PLACED'
        ? `order-placed:${sale.id}`
        : `order-paid:${sale.id}`;
    const result: OrderMessageOutcome = {
      skipped: null,
      sms: null,
      email: null,
    };
    let failure: Error | null = null;

    if (smsOn) {
      const phoneRaw = sale.customer?.phone || sale.customer_phone || '';
      try {
        result.sms = await this.sendSms(
          consumerId,
          phoneRaw ? normalizeBdMobile(phoneRaw) : null,
          text.sms,
          `${keyBase}:sms`,
        );
      } catch (error) {
        failure =
          error instanceof Error ? error : new Error(errorMessage(error));
        result.sms = 'failed';
        this.logger.warn(`Order SMS ${keyBase} failed: ${errorMessage(error)}`);
      }
    }
    if (emailOn) {
      // Email only when the customer gave an address
      const to = (sale.customer_email || sale.customer?.email || '').trim();
      if (!to) {
        result.email = 'skipped';
      } else {
        try {
          result.email = await this.sendEmail({
            consumerId,
            saleId: sale.id,
            kind,
            to,
            key: `${keyBase}:email`,
            shop,
            shopEmail: sale.consumer.email,
            content: text.email,
          });
        } catch (error) {
          failure =
            error instanceof Error ? error : new Error(errorMessage(error));
          result.email = 'failed';
          this.logger.warn(
            `Order email ${keyBase} failed: ${errorMessage(error)}`,
          );
        }
      }
    }
    // The other channel was still tried; throwing now only lets the queue retry what failed (every key makes that safe)
    if (failure) throw failure;
    return result;
  }

  private async sendSms(
    consumerId: number,
    phone: string | null,
    body: string,
    key: string,
  ): Promise<OrderMessageResult> {
    if (!phone) return 'invalid_number';
    // A customer who opted out of this shop's messages is not messaged, as with the invoice
    if (await this.compliance.isOptedOut(consumerId, phone)) return 'opted_out';
    const outcome = await this.sms.send({
      consumerId,
      to: phone,
      body,
      type: 'T',
      idempotencyKey: key,
      purpose: 'order_update',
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
        this.logger.warn(`Order SMS ${key} not sent: ${outcome.status}`);
        return 'not_available';
    }
  }

  private async sendEmail(input: {
    consumerId: number;
    saleId: number;
    kind: Kind;
    to: string;
    key: string;
    shop: string;
    shopEmail: string;
    content: {
      subject: string;
      heading: string;
      paragraphs: string[];
      footer: string;
    };
  }): Promise<OrderMessageResult> {
    // Claim first: a repeated event or a queue retry finds the row and sends nothing
    const claim = await this.prisma.storeMessageDelivery.createMany({
      data: [
        {
          consumer_id: input.consumerId,
          sale_id: input.saleId,
          kind: input.kind,
          channel: 'EMAIL',
          idempotency_key: input.key,
        },
      ],
      skipDuplicates: true,
    });
    if (claim.count === 0) return 'duplicate';
    const rendered = renderEmail(input.content);
    try {
      const outcome = await this.email.send(
        {
          to: input.to,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          from: fromAddress(this.config.emailFrom, input.shop),
          replyTo: input.shopEmail || undefined,
          kind: input.kind === 'ORDER_PLACED' ? 'order-placed' : 'order-paid',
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

  private release(key: string) {
    return this.prisma.storeMessageDelivery.deleteMany({
      where: { idempotency_key: key },
    });
  }
}
