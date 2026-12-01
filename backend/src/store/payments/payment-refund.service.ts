import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PaymentAttempt, PaymentRefund } from '@prisma/client';
import { ADAPTERS } from './adapters';
import {
  AttemptView,
  GatewayError,
  poisha,
  twoDecimals,
} from './gateway-adapter';
import {
  PaymentGatewaysService,
  PaymentActor,
} from './payment-gateways.service';
import { PrismaService } from '../../prisma/prisma.service';

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const SETTLED = ['PAID', 'PARTIAL_REFUNDED'] as const;

export interface RefundOutcome {
  refund_id: number;
  status: PaymentRefund['status'];
  message: string | null;
  gateway: string;
}

/**
 * Refunds of gateway payments (PLAN 13.2). The refund row is written before the gateway is asked, and the amount that can
 * still be refunded is worked out under a lock on the attempt, so two clicks cannot refund the same money twice. The
 * gateway call is made outside any transaction; a failed one leaves a FAILED row staff can retry or do in the gateway panel.
 */
@Injectable()
export class PaymentRefundService {
  private readonly logger = new Logger(PaymentRefundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: PaymentGatewaysService,
  ) {}

  /** The paid attempt of an order that can still be refunded, with what is left, or null when the order was not paid online */
  async refundableFor(consumerId: number, saleId: number) {
    const attempt = await this.prisma.paymentAttempt.findFirst({
      where: {
        consumer_id: consumerId,
        sale_id: saleId,
        status: { in: [...SETTLED, 'REFUNDED'] },
      },
      include: { refunds: { where: { status: { in: ['PENDING', 'DONE'] } } } },
    });
    if (!attempt) return null;
    const left =
      cents(attempt.amount) -
      attempt.refunds.reduce((sum, r) => sum + cents(r.amount), 0);
    const adapter = ADAPTERS[attempt.gateway];
    return {
      attempt_id: attempt.id,
      gateway: adapter.id,
      label: adapter.label,
      amount_left: left / 100,
      can_refund: left > 0 && typeof adapter.refund === 'function',
      // Money taken for an order that could not take it: not on the books, so it is refunded without a return
      unrecorded: attempt.failure_reason !== null,
    };
  }

  /** Refunds `amount` of the order's online payment. `returnId` ties the refund to a return in the Returns screen. */
  async refundOrder(input: {
    consumerId: number;
    saleId: number;
    amount: number;
    returnId?: number | null;
    actor: PaymentActor;
    reason?: string;
  }): Promise<RefundOutcome> {
    const amountCents = poisha(String(input.amount));
    if (amountCents === null || amountCents <= 0) {
      throw new BadRequestException('Enter an amount to refund.');
    }

    const prepared = await this.prisma.$transaction(async (tx) => {
      const found = await tx.paymentAttempt.findFirst({
        where: {
          consumer_id: input.consumerId,
          sale_id: input.saleId,
          status: { in: [...SETTLED] },
        },
        select: { id: true },
      });
      if (!found) {
        throw new BadRequestException(
          'This order was not paid through an online gateway.',
        );
      }
      await tx.$queryRaw`SELECT "id" FROM "payment_attempts" WHERE "id" = ${found.id} FOR UPDATE`;
      const attempt = await tx.paymentAttempt.findUniqueOrThrow({
        where: { id: found.id },
      });
      const adapter = ADAPTERS[attempt.gateway];
      if (!adapter.refund) {
        throw new BadRequestException(
          `${adapter.label} refunds are done in the ${adapter.label} panel. Refund it there.`,
        );
      }
      const active = await tx.paymentRefund.aggregate({
        where: { attempt_id: attempt.id, status: { in: ['PENDING', 'DONE'] } },
        _sum: { amount: true },
      });
      const left = cents(attempt.amount) - cents(active._sum.amount);
      if (amountCents > left) {
        throw new BadRequestException(
          `Only ৳${(left / 100).toFixed(2)} of this payment can still be refunded.`,
        );
      }
      const refund = await tx.paymentRefund.create({
        data: {
          consumer_id: input.consumerId,
          attempt_id: attempt.id,
          return_id: input.returnId ?? null,
          amount: amountCents / 100,
          created_by_id: input.actor.userId ?? null,
        },
      });
      await this.gateways.audit(
        tx,
        input.consumerId,
        input.actor,
        'payment.refund_requested',
        attempt.id,
        {
          refund_id: refund.id,
          amount: twoDecimals(amountCents / 100),
        },
      );
      return { attempt, refund };
    });
    return this.send(
      prepared.attempt,
      prepared.refund,
      input.reason ?? 'Order refund',
      input.actor,
    );
  }

  /** Tries a FAILED refund again (the gateway was down, or refused and staff fixed the cause) */
  async retry(
    consumerId: number,
    refundId: number,
    actor: PaymentActor,
  ): Promise<RefundOutcome> {
    const refund = await this.prisma.paymentRefund.findFirst({
      where: { id: refundId, consumer_id: consumerId },
      include: { attempt: true },
    });
    if (!refund) throw new NotFoundException('Refund not found.');
    if (refund.status !== 'FAILED') {
      throw new BadRequestException(
        'Only a refund that failed can be tried again.',
      );
    }
    const claimed = await this.prisma.paymentRefund.updateMany({
      where: { id: refund.id, status: 'FAILED' },
      data: { status: 'PENDING', message: null },
    });
    if (claimed.count === 0) {
      throw new BadRequestException('This refund is already being sent.');
    }
    return this.send(
      refund.attempt,
      { ...refund, status: 'PENDING' },
      'Order refund',
      actor,
    );
  }

  /**
   * Asks the gateway about refunds it only started (SSLCommerz: `success` means initiated, then `processing`): a finished one
   * becomes DONE, a refused one FAILED and the money counts as not refunded again. Called by the payment reconcile job.
   */
  async reconcilePending(now = new Date(), batch = 50) {
    const due = await this.prisma.paymentRefund.findMany({
      where: {
        status: 'PENDING',
        updated_at: { lt: new Date(now.getTime() - 5 * 60_000) },
        created_at: { gt: new Date(now.getTime() - 30 * 86_400_000) },
        // Only gateways that can be asked: PortWallet's pending refunds would otherwise fill every batch. A refund without
        // a gateway id (sent, no answer) can only be looked up on a gateway that lists a payment's refunds (bKash).
        OR: [
          {
            gateway_ref: { not: null },
            attempt: {
              gateway: {
                in: Object.values(ADAPTERS)
                  .filter((adapter) => 'refundStatus' in adapter)
                  .map((adapter) => adapter.prismaId),
              },
            },
          },
          {
            gateway_ref: null,
            attempt: {
              gateway: {
                in: Object.values(ADAPTERS)
                  .filter((adapter) => 'refundStatusByPayment' in adapter)
                  .map((adapter) => adapter.prismaId),
              },
            },
          },
        ],
      },
      orderBy: { updated_at: 'asc' },
      take: batch,
      include: { attempt: true },
    });
    let done = 0;
    let failed = 0;
    for (const refund of due) {
      const adapter = ADAPTERS[refund.attempt.gateway];
      try {
        const { ctx } = await this.gateways.contextFor(
          refund.consumer_id,
          adapter,
          undefined,
          refund.attempt.mode,
        );
        // The ids of this payment's other refunds, so one gateway record is never matched to two of our refunds
        const others = await this.prisma.paymentRefund.findMany({
          where: {
            attempt_id: refund.attempt_id,
            id: { not: refund.id },
            gateway_ref: { not: null },
          },
          select: { gateway_ref: true },
        });
        const answer = await adapter.refundStatus!(ctx, {
          attempt: {
            id: refund.attempt.id,
            amount: twoDecimals(Number(refund.attempt.amount)),
            gatewayRef: refund.attempt.gateway_ref,
            gatewayTxnId: refund.attempt.gateway_txn_id,
          },
          refundId: refund.gateway_ref,
          amount: twoDecimals(Number(refund.amount)),
          requestedAt: refund.created_at.getTime(),
          earlierRefundIds: others.map((r) => r.gateway_ref as string),
        });
        if (answer.state === 'PENDING') {
          // Touch the row so the next batch asks the others first
          await this.prisma.paymentRefund.update({
            where: { id: refund.id },
            data: { message: refund.message },
          });
          continue;
        }
        await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "payment_attempts" WHERE "id" = ${refund.attempt_id} FOR UPDATE`;
          await tx.paymentRefund.updateMany({
            where: { id: refund.id, status: 'PENDING' },
            data: {
              status: answer.state,
              message:
                answer.state === 'FAILED' ? (answer.message ?? null) : null,
              // A refund found by its payment gets the gateway's id now, so no other refund of ours can claim it
              ...(answer.refundId && !refund.gateway_ref
                ? { gateway_ref: answer.refundId }
                : {}),
            },
          });
          if (refund.return_id) {
            // The return's own line says what happened to the money
            await tx.returnPayment.updateMany({
              where: {
                return_id: refund.return_id,
                payment_method: 'ONLINE_GATEWAY',
                reference: 'Gateway refund pending',
              },
              data: {
                reference:
                  answer.state === 'DONE'
                    ? 'Refunded to the gateway'
                    : 'Gateway refund failed: refund it in the gateway panel or retry',
              },
            });
          }
          const active = await tx.paymentRefund.aggregate({
            where: {
              attempt_id: refund.attempt_id,
              status: { in: ['PENDING', 'DONE'] },
            },
            _sum: { amount: true },
          });
          const total = cents(active._sum.amount);
          await tx.paymentAttempt.update({
            where: { id: refund.attempt_id },
            data: {
              status:
                total <= 0
                  ? 'PAID'
                  : total >= cents(refund.attempt.amount)
                    ? 'REFUNDED'
                    : 'PARTIAL_REFUNDED',
            },
          });
          await this.gateways.audit(
            tx,
            refund.consumer_id,
            {},
            `payment.refund_${answer.state.toLowerCase()}`,
            refund.attempt_id,
            { refund_id: refund.id },
          );
        });
        if (answer.state === 'DONE') done++;
        else failed++;
      } catch (error) {
        this.logger.warn(
          `Refund ${refund.id} status check failed: ${(error as Error).name}`,
        );
        // Touch the row: the job runs every minute and a failing one must still be asked only every 5 minutes
        await this.prisma.paymentRefund.updateMany({
          where: { id: refund.id, status: 'PENDING' },
          data: { message: refund.message },
        });
      }
    }
    return { checked: due.length, done, failed };
  }

  private async send(
    attempt: PaymentAttempt,
    refund: PaymentRefund,
    reason: string,
    actor: PaymentActor,
  ): Promise<RefundOutcome> {
    const adapter = ADAPTERS[attempt.gateway];
    let outcome: {
      ok: boolean;
      refundId?: string;
      pending?: boolean;
      message?: string;
    };
    try {
      const { ctx } = await this.gateways.contextFor(
        attempt.consumer_id,
        adapter,
        undefined,
        attempt.mode,
      );
      const view: AttemptView = {
        id: attempt.id,
        amount: twoDecimals(Number(attempt.amount)),
        gatewayRef: attempt.gateway_ref,
        gatewayTxnId: attempt.gateway_txn_id,
      };
      const earlier = await this.prisma.paymentRefund.findMany({
        where: {
          attempt_id: attempt.id,
          id: { not: refund.id },
          gateway_ref: { not: null },
        },
        select: { gateway_ref: true },
      });
      outcome = await adapter.refund!(ctx, {
        earlierRefundIds: earlier.map((r) => r.gateway_ref as string),
        attempt: view,
        amount: twoDecimals(Number(refund.amount)),
        reason,
        refundKey: `r${refund.id}`,
      });
    } catch (error) {
      if (!(error instanceof GatewayError)) {
        this.logger.warn(
          `Refund ${refund.id} failed: ${(error as Error).name}`,
        );
      }
      outcome = {
        ok: false,
        message:
          error instanceof GatewayError
            ? error.message
            : 'The refund could not be sent. Refund it in the gateway panel, or try again.',
      };
    }
    const status = outcome.ok
      ? outcome.pending
        ? 'PENDING'
        : 'DONE'
      : 'FAILED';
    await this.prisma.$transaction(async (tx) => {
      await tx.paymentRefund.update({
        where: { id: refund.id },
        data: {
          status,
          gateway_ref: outcome.refundId ?? null,
          message: outcome.message ?? null,
        },
      });
      if (status === 'DONE' || status === 'PENDING') {
        await tx.$queryRaw`SELECT "id" FROM "payment_attempts" WHERE "id" = ${attempt.id} FOR UPDATE`;
        const active = await tx.paymentRefund.aggregate({
          where: {
            attempt_id: attempt.id,
            status: { in: ['PENDING', 'DONE'] },
          },
          _sum: { amount: true },
        });
        const total = cents(active._sum.amount);
        await tx.paymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status:
              total >= cents(attempt.amount) ? 'REFUNDED' : 'PARTIAL_REFUNDED',
          },
        });
      }
      await this.gateways.audit(
        tx,
        attempt.consumer_id,
        actor,
        `payment.refund_${status.toLowerCase()}`,
        attempt.id,
        {
          refund_id: refund.id,
        },
      );
    });
    return {
      refund_id: refund.id,
      status,
      message: outcome.message ?? null,
      gateway: adapter.id,
    };
  }
}
