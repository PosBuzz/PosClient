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
import { PaymentPipelineService } from './payment-pipeline.service';
import { PaymentRefundService } from './payment-refund.service';
import { recordOrderPayment } from './sale-payment-recorder';
import { PAYMENT_UNCONFIRMED_FLAG } from './unconfirmed';

/** The newest checks of an attempt the dialog shows; older ones stay in the database for 90 days */
const CHECKS_SHOWN = 30;
const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const MANUAL_LABEL = { MANUAL_BKASH: 'bKash', MANUAL_NAGAD: 'Nagad' } as const;

/** What staff see and do about the payment of one web order in the POS (Online Orders and Returns) */
@Injectable()
export class PaymentOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: PaymentGatewaysService,
    private readonly refunds: PaymentRefundService,
    private readonly pipeline: PaymentPipelineService,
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
      include: {
        refunds: { orderBy: { id: 'desc' } },
        checks: {
          orderBy: [{ checked_at: 'desc' }, { id: 'desc' }],
          take: CHECKS_SHOWN,
        },
      },
    });
    const refundable = await this.refunds.refundableFor(consumerId, saleId);
    const due = cents(sale.total_amount) - cents(sale.received_amount);
    // The same rule as `UNCONFIRMED_ATTEMPT`, which the Online Orders list queries with
    const unconfirmed = (a: (typeof attempts)[number]) =>
      sale.payment_status !== 'paid' &&
      a.status === 'EXPIRED' &&
      !a.failure_reason &&
      a.return_claimed_paid_at !== null;
    return {
      unconfirmed_message: attempts.some(unconfirmed)
        ? PAYMENT_UNCONFIRMED_FLAG
        : null,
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
        unconfirmed: unconfirmed(a),
        checks: a.checks.map((c) => ({
          id: String(c.id),
          at: c.checked_at,
          source: c.source,
          hint: c.hint,
          gateway_status: c.gateway_status,
          result_status: c.result_status,
          note: c.note,
          answer: c.answer,
        })),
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

  /**
   * "Check again" in the Payment dialog (D-102): ask the gateway about one attempt of this shop's order and record the money
   * if it has it. The same safeguards as the return and the IPN apply; nothing staff do here can invent a payment.
   */
  async checkAgain(
    consumerId: number,
    saleId: number,
    attemptId: string,
    actor: PaymentActor,
  ) {
    await this.webOrder(consumerId, saleId);
    const attempt = await this.prisma.paymentAttempt.findFirst({
      where: { id: attemptId, consumer_id: consumerId, sale_id: saleId },
      select: { id: true },
    });
    if (!attempt) {
      throw new NotFoundException('We could not find that payment.');
    }
    const result = await this.pipeline.settle(attempt.id, undefined, {
      source: 'STAFF',
    });
    await this.gateways.audit(
      this.prisma,
      consumerId,
      actor,
      'payment.staff_check',
      attempt.id,
      { sale_id: saleId, gateway_status: result.gatewayStatus ?? null },
    );
    let message: string;
    if (result.gatewayStatus === undefined) {
      message =
        'This payment is already decided, so the gateway was not asked.';
    } else if (result.paid) {
      message =
        'The gateway says this payment is paid. It is recorded on the order.';
    } else if (result.gatewayStatus === 'ERROR') {
      message = `The gateway could not be asked: ${result.error}`;
    } else if (result.gatewayStatus === 'PAID') {
      message =
        'The gateway reports a payment, but it could not be put on the order. See the details below.';
    } else {
      message = 'The gateway still does not show a payment.';
    }
    return {
      ...(await this.summary(consumerId, saleId)),
      check: { paid: result.paid, message },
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
