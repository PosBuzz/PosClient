import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ADAPTERS } from './adapters';
import {
  PaymentGatewaysService,
  PaymentActor,
} from './payment-gateways.service';
import { PaymentRefundService } from './payment-refund.service';
import { recordOrderPayment } from './sale-payment-recorder';

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const MANUAL_LABEL = { MANUAL_BKASH: 'bKash', MANUAL_NAGAD: 'Nagad' } as const;

/** What staff see and do about the payment of one web order in the POS (Online Orders and Returns) */
@Injectable()
export class PaymentOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: PaymentGatewaysService,
    private readonly refunds: PaymentRefundService,
  ) {}

  private async webOrder(consumerId: number, saleId: number) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id: saleId,
        consumer_id: consumerId,
        is_online_order: true,
        sale_type: 'sale',
        deleted_at: null,
      },
      select: {
        id: true,
        sale_number: true,
        total_amount: true,
        received_amount: true,
        payment_status: true,
        online_order_meta: {
          select: { source: true, payment_method: true, payment_ref: true },
        },
      },
    });
    if (!sale) throw new NotFoundException('Order not found');
    return sale;
  }

  /** The payment side of an order: how the customer chose to pay, what arrived, and what can be done next */
  async summary(consumerId: number, saleId: number) {
    const sale = await this.webOrder(consumerId, saleId);
    const meta = sale.online_order_meta;
    const attempts = await this.prisma.paymentAttempt.findMany({
      where: { consumer_id: consumerId, sale_id: saleId },
      orderBy: { created_at: 'desc' },
      include: { refunds: { orderBy: { id: 'desc' } } },
    });
    const refundable = await this.refunds.refundableFor(consumerId, saleId);
    const due = cents(sale.total_amount) - cents(sale.received_amount);
    return {
      sale_id: sale.id,
      order_number: sale.sale_number,
      method: meta?.payment_method ?? 'COD',
      method_label:
        meta?.payment_method === 'ONLINE'
          ? 'Online payment'
          : meta?.payment_method === 'MANUAL_BKASH' ||
              meta?.payment_method === 'MANUAL_NAGAD'
            ? `${MANUAL_LABEL[meta.payment_method]} (send money)`
            : 'Cash on delivery',
      customer_reference: meta?.payment_ref ?? null,
      payment_status: sale.payment_status,
      due: due / 100,
      can_verify_manual:
        (meta?.payment_method === 'MANUAL_BKASH' ||
          meta?.payment_method === 'MANUAL_NAGAD') &&
        due > 0,
      attempts: attempts.map((a) => ({
        id: a.id,
        gateway: ADAPTERS[a.gateway].label,
        mode: a.mode,
        amount: Number(a.amount),
        status: a.status,
        failure_reason: a.failure_reason,
        // Paid, but SSLCommerz marked it risk level 1: staff check it before shipping
        risk_flagged:
          a.gateway === 'SSLCOMMERZ' &&
          (a.raw_last as { risk_level?: unknown } | null)?.risk_level === '1',
        transaction_id: a.gateway_txn_id,
        created_at: a.created_at,
        refunds: a.refunds.map((r) => ({
          id: r.id,
          amount: Number(r.amount),
          status: r.status,
          message: r.message,
          created_at: r.created_at,
        })),
      })),
      refund: refundable,
    };
  }

  /** Staff checked the money arrived in the shop's bKash / Nagad and record it (PLAN 13.1: recorded, not charged) */
  async verifyManual(
    consumerId: number,
    saleId: number,
    amount: number | undefined,
    actor: PaymentActor,
  ) {
    const sale = await this.webOrder(consumerId, saleId);
    const meta = sale.online_order_meta;
    if (
      meta?.payment_method !== 'MANUAL_BKASH' &&
      meta?.payment_method !== 'MANUAL_NAGAD'
    ) {
      throw new BadRequestException(
        'This order was not paid by bKash or Nagad send money.',
      );
    }
    const due = cents(sale.total_amount) - cents(sale.received_amount);
    if (due <= 0) {
      throw new ConflictException('This order is already paid in full.');
    }
    const amountCents = amount === undefined ? due : Math.round(amount * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      throw new BadRequestException('Enter the amount you received.');
    }
    const label = MANUAL_LABEL[meta.payment_method];
    const outcome = await this.prisma.$transaction(async (tx) => {
      const recorded = await recordOrderPayment(tx, {
        consumerId,
        saleId,
        amountCents,
        method: 'MFS',
        reference: `${label} ${meta.payment_ref ?? ''}`.trim(),
      });
      if (recorded.recorded) {
        await this.gateways.audit(
          tx,
          consumerId,
          actor,
          'payment.manual_verified',
          String(saleId),
          {
            method: meta.payment_method,
            amount: (amountCents / 100).toFixed(2),
          },
        );
      }
      return recorded;
    });
    if (!outcome.recorded) {
      throw outcome.reason === 'ALREADY_PAID'
        ? new ConflictException('This order is already paid in full.')
        : outcome.reason === 'ORDER_CLOSED'
          ? new BadRequestException(
              'Cannot record a payment on a cancelled or returned order.',
            )
          : new BadRequestException(
              `That is more than the ৳${(due / 100).toFixed(2)} still owed.`,
            );
    }
    return this.summary(consumerId, saleId);
  }
}
