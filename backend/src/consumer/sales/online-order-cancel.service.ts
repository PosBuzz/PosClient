import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { GroupPermission } from '../../common/features/permission-catalog';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentRefundService } from '../../store/payments/payment-refund.service';
import { RewardsService } from '../rewards/services/rewards.service';
import {
  CancelRefundChoice,
  UpdateOnlineOrderStatusDto,
} from './dto/update-online-order-status.dto';
import { SalesService } from './services/sales.service';

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const taka = (c: number) => `৳${(c / 100).toFixed(2)}`;
/** Payment lines that are not money the customer handed over: redeemed points and cash a partner holds */
const NOT_MONEY = ['CREDIT', 'DELIVERY_PARTNER'];

export interface CancelPreview {
  /** Only a website order asks for a choice; a hand-entered online order is cancelled as before */
  is_web: boolean;
  already_cancelled: boolean;
  /** Money recorded on the order (online gateway, send-money, anything but points and partner cash) */
  received_amount: number;
  gateway: {
    gateway: string;
    label: string;
    amount_left: number;
    can_refund: boolean;
  } | null;
  /** Money received that the gateway cannot give back (send-money, cash): staff hand it back themselves */
  other_amount: number;
  points_to_return: number;
  /** The caller may refund to the gateway (`online_store.payments.refund`) */
  can_refund_permission: boolean;
  /** A choice is required to cancel: money was received */
  needs_choice: boolean;
}

export interface CancelResult {
  choice: CancelRefundChoice | null;
  received_amount: number;
  refund: {
    id: number | null;
    status: string;
    amount: number;
    gateway: string | null;
    message: string | null;
  } | null;
  other_amount: number;
  points_returned: number;
}

interface Pending {
  recordId: number;
  gatewayAmountCents: number;
  receivedCents: number;
  otherCents: number;
  points: number;
  choice: CancelRefundChoice;
}

/**
 * Cancelling a website order that has money on it (D-120). The server will not cancel such an order without an explicit
 * choice: "refund to the online gateway" (through the existing refund service, which already refuses to refund more than was
 * paid) or "cancel without refund" (recorded in `online_order_cancellations` and the store audit log). Points the customer
 * redeemed on the order go back by the same rule as a return of a credit payment. A hand-entered online order, and any
 * other status change, goes through `SalesService.updateOnlineOrderStatus` exactly as before.
 */
@Injectable()
export class OnlineOrderCancelService {
  private readonly logger = new Logger(OnlineOrderCancelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesService,
    private readonly refunds: PaymentRefundService,
    private readonly rewards: RewardsService,
  ) {}

  /** What cancelling would do, for the cancel dialog */
  async preview(
    consumerId: number,
    saleId: number,
    permissions: readonly string[] | undefined,
  ): Promise<CancelPreview> {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id: saleId,
        consumer_id: consumerId,
        is_online_order: true,
        deleted_at: null,
      },
      select: {
        online_order_status: true,
        customer_id: true,
        online_order_meta: { select: { source: true } },
        payments: { select: { amount: true, payment_method: true } },
      },
    });
    if (!sale) throw new NotFoundException('Online order not found.');
    const isWeb = sale.online_order_meta?.source === 'WEB';
    const money = this.money(sale.payments);
    const gateway = isWeb
      ? await this.refunds.refundableFor(consumerId, saleId)
      : null;
    const gatewayLeftCents = gateway
      ? Math.round(gateway.amount_left * 100)
      : 0;
    const refundableCents = gateway?.can_refund
      ? Math.min(gatewayLeftCents, money.receivedCents)
      : 0;
    return {
      is_web: isWeb,
      already_cancelled: sale.online_order_status === 'CANCELLED',
      received_amount: money.receivedCents / 100,
      gateway: gateway
        ? {
            gateway: gateway.gateway,
            label: gateway.label,
            amount_left: gateway.amount_left,
            can_refund: gateway.can_refund,
          }
        : null,
      other_amount: (money.receivedCents - refundableCents) / 100,
      points_to_return:
        isWeb && sale.customer_id
          ? await this.pointsFor(consumerId, money.creditCents)
          : 0,
      can_refund_permission: Boolean(
        permissions?.includes(GroupPermission.onlineStorePaymentsRefund),
      ),
      needs_choice:
        isWeb &&
        sale.online_order_status !== 'CANCELLED' &&
        money.receivedCents > 0,
    };
  }

  /**
   * The status change of the Online Orders screen. Cancelling a website order with money on it needs the refund choice;
   * reopening one whose money or points were given back is refused; everything else is unchanged.
   */
  async updateStatus(
    id: number,
    dto: UpdateOnlineOrderStatusDto,
    consumerId: number,
    userId: number | null,
    canManageWeb: boolean,
    permissions: readonly string[] | undefined,
    ip: string | null,
  ) {
    const canRefund = Boolean(
      permissions?.includes(GroupPermission.onlineStorePaymentsRefund),
    );
    let pending: Pending | null = null;
    // Looked up before the transaction (it may call a gateway adapter's lookups); every figure that matters is re-read under the lock
    const gateway =
      dto.status === 'CANCELLED' && dto.refund_choice === 'REFUND_TO_GATEWAY'
        ? await this.refunds.refundableFor(consumerId, id)
        : null;

    const sale = await this.sales.updateOnlineOrderStatus(
      id,
      dto,
      consumerId,
      userId,
      canManageWeb,
      async (tx, apply): Promise<unknown> => {
        await tx.$queryRaw`SELECT "id" FROM "sales" WHERE "id" = ${id} AND "consumer_id" = ${consumerId} FOR UPDATE`;
        const current = await tx.sale.findFirst({
          where: { id, consumer_id: consumerId, is_online_order: true },
          select: {
            online_order_status: true,
            customer_id: true,
            sale_number: true,
            online_order_meta: { select: { source: true } },
            payments: { select: { amount: true, payment_method: true } },
          },
        });
        const isWeb = current?.online_order_meta?.source === 'WEB';
        if (!current || !isWeb) return apply();

        if (
          current.online_order_status === 'CANCELLED' &&
          dto.status !== 'CANCELLED'
        ) {
          await this.assertCanReopen(tx, id);
          return apply();
        }
        if (
          dto.status !== 'CANCELLED' ||
          current.online_order_status === 'CANCELLED'
        ) {
          return apply();
        }

        const money = this.money(current.payments);
        const choice = dto.refund_choice ?? null;
        if (money.receivedCents > 0) {
          if (!choice) {
            throw new BadRequestException(
              `This order has ${taka(money.receivedCents)} paid on it. Choose what to do with the money before cancelling: refund it to the online gateway, or cancel without a refund.`,
            );
          }
        }
        let gatewayAmountCents = 0;
        if (money.receivedCents > 0 && choice === 'REFUND_TO_GATEWAY') {
          if (!canRefund) {
            throw new ForbiddenException(
              'You need the permission to refund online payments to refund this order. You can cancel it without a refund instead, and the choice is recorded.',
            );
          }
          if (!gateway?.can_refund) {
            throw new BadRequestException(
              gateway
                ? `${gateway.label} refunds are done in the ${gateway.label} panel. Refund it there, then cancel without a refund.`
                : 'This order was not paid through an online gateway that can refund it. Refund the customer yourself, then cancel without a refund.',
            );
          }
          gatewayAmountCents = Math.min(
            Math.round(gateway.amount_left * 100),
            money.receivedCents,
          );
          if (gatewayAmountCents <= 0) {
            throw new BadRequestException(
              'Nothing is left to refund on this order. Cancel it without a refund.',
            );
          }
        }

        await apply();

        // Points the customer spent on the order go back once, by the rule a returned credit payment follows
        let points = 0;
        if (current.customer_id && money.creditCents > 0) {
          const reference = `CANCEL-CREDIT-REFUND-${id}`;
          const given = await tx.rewardsPointTransaction.findFirst({
            where: { consumer_id: consumerId, reference },
            select: { id: true },
          });
          if (!given) {
            const written = await this.rewards.processCreditRefund(
              consumerId,
              current.customer_id,
              money.creditCents / 100,
              id,
              undefined,
              reference,
              tx,
            );
            points = written?.points ?? 0;
          }
        }

        if (money.receivedCents === 0 && points === 0) return undefined;
        const effective: CancelRefundChoice =
          choice ?? CancelRefundChoice.NO_REFUND;
        const record = await tx.onlineOrderCancellation.create({
          data: {
            consumer_id: consumerId,
            sale_id: id,
            user_id: userId,
            choice: effective,
            received_amount: money.receivedCents / 100,
            refund_amount: gatewayAmountCents / 100,
            refund_status: gatewayAmountCents > 0 ? 'NOT_STARTED' : null,
            points_returned: points,
          },
        });
        if (money.receivedCents > 0) {
          await tx.storeAuditLog.create({
            data: {
              consumer_id: consumerId,
              user_id: userId,
              action:
                effective === 'REFUND_TO_GATEWAY'
                  ? 'order.cancelled_refund_requested'
                  : 'order.cancelled_without_refund',
              entity: 'order',
              entity_id: String(id),
              diff: {
                sale_number: current.sale_number,
                received: money.receivedCents / 100,
                refund_requested: gatewayAmountCents / 100,
                points_returned: points,
              },
              ip,
            },
          });
        }
        pending = {
          recordId: record.id,
          gatewayAmountCents,
          receivedCents: money.receivedCents,
          otherCents: money.receivedCents - gatewayAmountCents,
          points,
          choice: effective,
        };
        return undefined;
      },
    );

    const settled = pending as Pending | null;
    if (!settled) return { ...sale, cancellation: null };
    return {
      ...sale,
      cancellation: await this.finish(consumerId, id, userId, ip, settled),
    };
  }

  /** The gateway call, made after the cancellation is saved; a failure leaves the order cancelled and a refund staff can retry */
  private async finish(
    consumerId: number,
    saleId: number,
    userId: number | null,
    ip: string | null,
    pending: Pending,
  ): Promise<CancelResult> {
    let refund: CancelResult['refund'] = null;
    if (pending.gatewayAmountCents > 0) {
      let id: number | null = null;
      let status = 'NOT_STARTED';
      let message: string | null = null;
      let gateway: string | null = null;
      try {
        const outcome = await this.refunds.refundOrder({
          consumerId,
          saleId,
          amount: pending.gatewayAmountCents / 100,
          actor: { userId, ip },
          reason: 'Order cancelled',
        });
        id = outcome.refund_id;
        status = outcome.status;
        message = outcome.message;
        gateway = outcome.gateway;
      } catch (error) {
        message =
          error instanceof BadRequestException ||
          error instanceof ConflictException ||
          error instanceof ForbiddenException
            ? error.message
            : 'The refund could not be started.';
        this.logger.warn(
          `Refund for cancelled order ${saleId} did not start: ${(error as Error).name}`,
        );
      }
      await this.prisma.onlineOrderCancellation.update({
        where: { id: pending.recordId },
        data: { refund_id: id, refund_status: status },
      });
      refund = {
        id,
        status,
        amount: pending.gatewayAmountCents / 100,
        gateway,
        message,
      };
    }
    return {
      choice: pending.choice,
      received_amount: pending.receivedCents / 100,
      refund,
      other_amount: pending.otherCents / 100,
      points_returned: pending.points,
    };
  }

  /** An order whose money or points were given back stays cancelled: reopening it would count that money twice */
  private async assertCanReopen(tx: Prisma.TransactionClient, saleId: number) {
    const given = await tx.onlineOrderCancellation.findFirst({
      where: {
        sale_id: saleId,
        OR: [{ choice: 'REFUND_TO_GATEWAY' }, { points_returned: { gt: 0 } }],
      },
      select: { choice: true },
    });
    if (given) {
      throw new ConflictException(
        given.choice === 'REFUND_TO_GATEWAY'
          ? "This order was cancelled and its payment was refunded, so it can't be reopened. Make a new order for the customer."
          : "This order was cancelled and the customer's reward points were given back, so it can't be reopened. Make a new order for the customer.",
      );
    }
  }

  private money(payments: { amount: unknown; payment_method: string }[]) {
    let received = 0;
    let credit = 0;
    for (const p of payments) {
      if (p.payment_method === 'CREDIT') credit += cents(p.amount);
      else if (!NOT_MONEY.includes(p.payment_method)) {
        received += cents(p.amount);
      }
    }
    return { receivedCents: received, creditCents: credit };
  }

  private async pointsFor(consumerId: number, creditCents: number) {
    if (creditCents <= 0) return 0;
    const settings = await this.rewards.getSettings(consumerId);
    return Math.max(
      0,
      Math.floor(creditCents / 100 / Number(settings.redemption_value)),
    );
  }
}
