import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PaymentAttempt, PaymentCheckSource, Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ConversionQueueService } from '../tracking/conversion-queue.service';
import { purchaseEventId } from '../tracking/purchase-event';
import { ADAPTERS, adapterBySlug } from './adapters';
import {
  AttemptView,
  GatewayError,
  PayStatus,
  PaymentGatewayAdapter,
  poisha,
  twoDecimals,
  VerifyResult,
} from './gateway-adapter';
import { PaymentGatewaysService } from './payment-gateways.service';
import { redact, redactAnswer } from './redact';
import { recordOrderPayment } from './sale-payment-recorder';

/**
 * When an open payment is asked about again, counted from the start of the attempt (PLAN 13.2 step 7, D-102): about 2, 5, 10
 * and 30 minutes, then 1, 3, 6, 12 and 24 hours. After the last one an unpaid attempt expires and is not asked again.
 */
export const RECHECK_AFTER_MS = [2, 5, 10, 30, 60, 180, 360, 720, 1440].map(
  (minutes) => minutes * 60_000,
);
export const RECONCILE_WINDOW_MS =
  RECHECK_AFTER_MS[RECHECK_AFTER_MS.length - 1];
/** After a return that claimed success and was not confirmed, paying again waits this long (D-102) */
export const PAY_AGAIN_HOLD_MS = 10 * 60_000;
/** The history of checks is kept this long */
export const CHECK_HISTORY_DAYS = 90;
/** How often a notice may make us ask again about an attempt that is already closed */
export const CLOSED_IPN_CHECKS_PER_HOUR = 10;

export const PAYMENT_PENDING_TEXT =
  'We have not received the payment yet. If you paid, it can take a few minutes: check your order, or contact the shop.';
export const PAYMENT_CHECKING_TEXT =
  'We are checking your payment with the gateway. Please do not pay again yet: it can take a few minutes. Check your order later, or contact the shop.';
export const PAYMENT_UNCONFIRMED_TEXT =
  'We could not confirm this payment. If money left your account, do not pay again: contact the shop.';
export const PAY_AGAIN_HELD_TEXT =
  'We are still checking your last payment. Please wait a few minutes before paying again. If money left your account, do not pay again: contact the shop.';

/** `pa_` and 24 hex characters: unguessable (it is also the customer's way back from the gateway) and short enough for a 30-character gateway field */
export const newAttemptId = () => `pa_${randomBytes(12).toString('hex')}`;
const ATTEMPT_ID = /^pa_[0-9a-f]{24}$/;
export const isAttemptId = (value: unknown): value is string =>
  typeof value === 'string' && ATTEMPT_ID.test(value);

export interface SettleResult {
  status: PaymentAttempt['status'];
  saleId: number;
  paid: boolean;
  message: string | null;
  /** The customer's return claimed success and the gateway has not confirmed it */
  claimed?: boolean;
  /** What the gateway answered this time (ERROR: it could not be asked); absent when it was not asked */
  gatewayStatus?: PayStatus | 'ERROR';
  /** With ERROR: why, in words for staff */
  error?: string;
}

/** Who caused a check; `scheduled` marks the recheck schedule's own checks, the only ones that move it along */
export interface CheckOptions {
  source: PaymentCheckSource;
  at?: Date;
  scheduled?: boolean;
}

type PayHint = { status: PayStatus; gatewayRef?: string };

const OPEN = ['CREATED', 'REDIRECTED'] as const;
const SETTLED = ['PAID', 'REFUNDED', 'PARTIAL_REFUNDED'] as const;
/** Closed without money: a notice or a staff check may still find that the gateway has it */
const CLOSED_UNPAID = ['FAILED', 'CANCELLED', 'EXPIRED'] as const;

const isOpen = (status: string) => (OPEN as readonly string[]).includes(status);
/** A closed attempt that may be asked about again: never one that did not start, or that was refused as a mismatch or duplicate */
const askableWhenClosed = (attempt: {
  status: string;
  failure_reason: string | null;
}) =>
  (CLOSED_UNPAID as readonly string[]).includes(attempt.status) &&
  !attempt.failure_reason;
const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

/**
 * The one payment pipeline (PLAN 13.2): start an attempt, send the customer to the gateway, treat the return and the IPN as
 * hints, ask the gateway itself, and only then record money. One attempt is settled once, under a row lock, so the browser
 * return, the IPN and a refresh arriving together make one payment (idempotent).
 */
@Injectable()
export class PaymentPipelineService {
  private readonly logger = new Logger(PaymentPipelineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: PaymentGatewaysService,
    private readonly features: FeatureService,
    private readonly conversions: ConversionQueueService,
  ) {}

  /** The gateways a shop may show at checkout now: On, and inside what the plan allows (the first N by position) */
  async availableGateways(consumerId: number) {
    if (
      !(await this.features.has(
        consumerId,
        FEATURE_KEYS.onlineStorePaymentGateways,
      ))
    ) {
      return [];
    }
    const limit = await this.features.limit(
      consumerId,
      FEATURE_KEYS.onlineStorePaymentGateways,
    );
    const rows = await this.prisma.storePaymentGateway.findMany({
      where: { consumer_id: consumerId, enabled: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    return (limit === null ? rows : rows.slice(0, limit)).map((row) => ({
      row,
      adapter: ADAPTERS[row.gateway],
    }));
  }

  /**
   * Begins paying a web order through a gateway. Returns where to send the customer. `origin` is the storefront address
   * the customer is on; its host was checked against the signed host by the caller.
   */
  async start(input: {
    consumerId: number;
    saleId: number;
    gatewaySlug: string;
    origin: string;
  }): Promise<{ attemptId: string; redirectUrl: string }> {
    const adapter = adapterBySlug(input.gatewaySlug);
    const available = (await this.availableGateways(input.consumerId)).find(
      (g) => g.adapter.id === adapter?.id,
    );
    if (!adapter || !available) {
      throw new BadRequestException(
        'That payment method is not available. Please choose another.',
      );
    }
    const sale = await this.prisma.sale.findFirst({
      where: {
        id: input.saleId,
        consumer_id: input.consumerId,
        is_online_order: true,
        deleted_at: null,
      },
      select: {
        id: true,
        sale_number: true,
        total_amount: true,
        received_amount: true,
        payment_status: true,
        online_order_status: true,
        customer_name: true,
        customer_phone: true,
        customer_email: true,
        online_order_meta: {
          select: {
            ship_address: true,
            ship_district: true,
            payment_method: true,
          },
        },
      },
    });
    if (!sale || sale.online_order_meta?.payment_method !== 'ONLINE') {
      throw new NotFoundException('We could not find that order.');
    }
    if (['CANCELLED', 'RETURNED'].includes(sale.online_order_status ?? '')) {
      throw new BadRequestException('This order was cancelled.');
    }
    const due = cents(sale.total_amount) - cents(sale.received_amount);
    if (due <= 0) throw new ConflictException('This order is already paid.');
    if (await this.payHeld(input.consumerId, sale.id)) {
      throw new ConflictException(PAY_AGAIN_HELD_TEXT);
    }

    const { ctx, row } = await this.gateways.contextFor(
      input.consumerId,
      adapter,
      available.row,
    );
    const attemptId = newAttemptId();
    await this.prisma.paymentAttempt.create({
      data: {
        id: attemptId,
        consumer_id: input.consumerId,
        sale_id: sale.id,
        gateway: adapter.prismaId,
        mode: row.mode,
        amount: due / 100,
      },
    });
    try {
      const started = await adapter.initiatePayment(ctx, {
        attemptId,
        amount: twoDecimals(due / 100),
        returnUrl: `${input.origin}/pay/return/${adapter.id}/${attemptId}`,
        ipnUrl: this.gateways.ipnUrl(adapter, row.webhook_token),
        customer: {
          name: sale.customer_name ?? 'Customer',
          phone: sale.customer_phone ?? '',
          email: sale.customer_email,
          address: sale.online_order_meta?.ship_address ?? 'Address',
          district: sale.online_order_meta?.ship_district ?? null,
        },
        orderNumber: sale.sale_number,
      });
      await this.prisma.paymentAttempt.update({
        where: { id: attemptId },
        data: { status: 'REDIRECTED', gateway_ref: started.gatewayRef },
      });
      return { attemptId, redirectUrl: started.redirectUrl };
    } catch (error) {
      const message =
        error instanceof GatewayError
          ? error.message
          : 'The payment could not be started.';
      await this.prisma.paymentAttempt.update({
        where: { id: attemptId },
        data: { status: 'FAILED', failure_reason: 'START_FAILED' },
      });
      if (!(error instanceof GatewayError)) {
        this.logger.error(
          `Payment start failed for attempt ${attemptId}: ${(error as Error).name}`,
        );
      }
      throw new ConflictException(message);
    }
  }

  /** The attempt of this shop and gateway, or a 404 (a customer holding a wrong or foreign id learns nothing) */
  async attemptOf(consumerId: number, gatewaySlug: string, attemptId: string) {
    const adapter = adapterBySlug(gatewaySlug);
    if (!adapter || !isAttemptId(attemptId)) {
      throw new NotFoundException('We could not find that payment.');
    }
    const attempt = await this.prisma.paymentAttempt.findFirst({
      where: {
        id: attemptId,
        consumer_id: consumerId,
        gateway: adapter.prismaId,
      },
    });
    if (!attempt) {
      throw new NotFoundException('We could not find that payment.');
    }
    return { attempt, adapter };
  }

  /**
   * Whether paying again must wait: a return of this order claimed success less than 10 minutes ago and the gateway has not
   * confirmed it yet, so a second payment could take the money twice.
   */
  async payHeld(consumerId: number, saleId: number, now = new Date()) {
    const held = await this.prisma.paymentAttempt.count({
      where: {
        consumer_id: consumerId,
        sale_id: saleId,
        status: { in: [...OPEN, 'EXPIRED'] },
        return_claimed_paid_at: {
          gt: new Date(now.getTime() - PAY_AGAIN_HOLD_MS),
        },
      },
    });
    return held > 0;
  }

  /**
   * Asks the gateway about an attempt and records the answer. Safe to call any number of times, from the customer's return,
   * the IPN, the recheck job and staff together: the attempt row is locked, and a settled attempt is only reported. A closed,
   * unpaid attempt is asked again only for an IPN or staff, and only a payment changes it.
   * `hint` is what the browser or IPN said; it chooses what to ask and never decides.
   */
  async settle(
    attemptId: string,
    hint?: PayHint,
    check: CheckOptions = { source: 'RECHECK' },
  ): Promise<SettleResult> {
    const at = check.at ?? new Date();
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT "id" FROM "payment_attempts" WHERE "id" = ${attemptId} FOR UPDATE`;
        if (!locked.length) {
          throw new NotFoundException('We could not find that payment.');
        }
        const attempt = await tx.paymentAttempt.findUniqueOrThrow({
          where: { id: attemptId },
        });
        const open = isOpen(attempt.status);
        const reopenable =
          (check.source === 'IPN' || check.source === 'STAFF') &&
          askableWhenClosed(attempt);
        if (!open && !reopenable) return this.done(attempt);

        // The return says "paid": until the gateway agrees the attempt is never closed, and paying again waits
        const claimedAt =
          attempt.return_claimed_paid_at ??
          (open && check.source === 'RETURN' && hint?.status === 'PAID'
            ? at
            : null);
        const checked = {
          last_checked_at: at,
          return_claimed_paid_at: claimedAt,
          ...(check.scheduled ? { last_scheduled_check_at: at } : {}),
        };

        const adapter = ADAPTERS[attempt.gateway];
        let verified: VerifyResult;
        try {
          const row = await tx.storePaymentGateway.findUnique({
            where: {
              consumer_id_gateway: {
                consumer_id: attempt.consumer_id,
                gateway: attempt.gateway,
              },
            },
          });
          if (!row) {
            throw new GatewayError('This payment method is no longer set up.');
          }
          const { ctx } = await this.gateways.contextFor(
            attempt.consumer_id,
            adapter,
            row,
            attempt.mode,
          );
          const view: AttemptView = {
            id: attempt.id,
            amount: twoDecimals(Number(attempt.amount)),
            gatewayRef: attempt.gateway_ref,
            gatewayTxnId: attempt.gateway_txn_id,
          };
          verified = await adapter.verify(ctx, view, hint);
        } catch (error) {
          // The gateway could not be asked right now: nothing is decided, the recheck job asks again
          const updated = await tx.paymentAttempt.update({
            where: { id: attemptId },
            data: checked,
          });
          if (!(error instanceof GatewayError)) {
            this.logger.warn(
              `Payment check failed for attempt ${attemptId}: ${(error as Error).name}`,
            );
          }
          const reason = error instanceof GatewayError ? error.message : null;
          await this.recordCheck(tx, updated, check, at, hint, {
            gatewayStatus: 'ERROR',
            note: reason ?? 'The gateway could not be asked.',
          });
          return {
            ...this.done(
              updated,
              open && claimedAt
                ? PAYMENT_CHECKING_TEXT
                : (reason ?? PAYMENT_PENDING_TEXT),
              'ERROR',
            ),
            error: reason ?? 'The gateway could not be asked.',
          };
        }

        const result = await this.apply(tx, attempt, verified, {
          ...checked,
          raw_last: redact(verified.raw) as Prisma.InputJsonValue,
          gateway_ref: verified.gatewayRef ?? attempt.gateway_ref,
        });
        const after = await tx.paymentAttempt.findUniqueOrThrow({
          where: { id: attemptId },
        });
        await this.recordCheck(tx, after, check, at, hint, {
          gatewayStatus: verified.status,
          note: after.failure_reason,
          answer: verified.raw,
        });
        return { ...result, gatewayStatus: verified.status };
      },
      { timeout: 45_000, maxWait: 10_000 },
    );
  }

  private done(
    attempt: PaymentAttempt,
    message: string | null = null,
    gatewayStatus?: PayStatus | 'ERROR',
  ): SettleResult {
    return {
      status: attempt.status,
      saleId: attempt.sale_id,
      paid:
        (SETTLED as readonly string[]).includes(attempt.status) &&
        !attempt.failure_reason,
      message,
      claimed: attempt.return_claimed_paid_at !== null,
      gatewayStatus,
    };
  }

  private async recordCheck(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    check: CheckOptions,
    at: Date,
    hint: PayHint | undefined,
    outcome: {
      gatewayStatus: PayStatus | 'ERROR';
      note: string | null;
      answer?: Record<string, unknown>;
    },
  ) {
    await tx.paymentCheck.create({
      data: {
        consumer_id: attempt.consumer_id,
        attempt_id: attempt.id,
        source: check.source,
        hint: hint?.status ?? null,
        gateway_status: outcome.gatewayStatus,
        result_status: attempt.status,
        note: outcome.note,
        answer: outcome.answer
          ? (redactAnswer(outcome.answer) as Prisma.InputJsonValue)
          : undefined,
        checked_at: at,
      },
    });
  }

  /** What the gateway's answer does to the attempt and the order; the caller holds the lock on the attempt */
  private async apply(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    verified: VerifyResult,
    base: Prisma.PaymentAttemptUncheckedUpdateInput,
  ): Promise<SettleResult> {
    const attemptId = attempt.id;
    const adapter = ADAPTERS[attempt.gateway];
    const open = isOpen(attempt.status);
    const save = (data: Prisma.PaymentAttemptUncheckedUpdateInput = {}) =>
      tx.paymentAttempt.update({
        where: { id: attemptId },
        data: { ...base, ...data },
      });
    if (verified.status !== 'PAID') {
      // A closed attempt stays as it was closed unless the gateway has the money
      if (!open) return this.done(await save());
      if (base.return_claimed_paid_at) {
        return this.done(await save(), PAYMENT_CHECKING_TEXT);
      }
      if (verified.status === 'PENDING') {
        return this.done(await save(), PAYMENT_PENDING_TEXT);
      }
      if (verified.status === 'CANCELLED' && verified.provisional) {
        const still = await save();
        return this.done(
          { ...still, status: 'CANCELLED' },
          'You cancelled the payment.',
        );
      }
      const status = verified.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
      return this.done(
        await save({ status }),
        verified.message ??
          (status === 'CANCELLED'
            ? 'You cancelled the payment.'
            : 'The payment did not go through.'),
      );
    }

    // The gateway says paid: it must be this attempt and this amount
    const paidCents = poisha(verified.amount);
    if (
      !verified.matchesOrder ||
      paidCents === null ||
      paidCents !== cents(attempt.amount)
    ) {
      const reason = verified.matchesOrder
        ? 'AMOUNT_MISMATCH'
        : 'ORDER_MISMATCH';
      const updated = await tx.paymentAttempt.update({
        where: { id: attemptId },
        data: {
          ...base,
          status: 'FAILED',
          failure_reason: reason,
          gateway_txn_id: verified.gatewayTxnId ?? attempt.gateway_txn_id,
        },
      });
      await this.gateways.audit(
        tx,
        attempt.consumer_id,
        {},
        'payment.mismatch',
        attempt.id,
        {
          sale_id: attempt.sale_id,
          gateway: adapter.id,
          reason,
        },
      );
      return this.done(
        updated,
        'The payment could not be confirmed. Please contact the shop.',
      );
    }

    // Lock the order, then see whether another attempt already settled it (a customer who paid twice)
    await tx.$queryRaw`SELECT "id" FROM "sales" WHERE "id" = ${attempt.sale_id} FOR UPDATE`;
    const other = await tx.paymentAttempt.findFirst({
      where: {
        sale_id: attempt.sale_id,
        id: { not: attempt.id },
        status: { in: [...SETTLED] },
      },
      select: { id: true },
    });
    const txn = verified.gatewayTxnId ?? attempt.gateway_txn_id;
    if (other) {
      const updated = await tx.paymentAttempt.update({
        where: { id: attemptId },
        data: {
          ...base,
          status: 'FAILED',
          failure_reason: 'DUPLICATE_PAYMENT',
          gateway_txn_id: txn,
        },
      });
      await this.gateways.audit(
        tx,
        attempt.consumer_id,
        {},
        'payment.duplicate',
        attempt.id,
        { sale_id: attempt.sale_id, other: other.id },
      );
      return this.done(
        updated,
        'This order was already paid. Please contact the shop for a refund.',
      );
    }
    const recorded = await recordOrderPayment(tx, {
      consumerId: attempt.consumer_id,
      saleId: attempt.sale_id,
      amountCents: paidCents,
      method: 'ONLINE_GATEWAY',
      reference: `${adapter.label} ${txn ?? attempt.id}`,
    });
    if (verified.riskNote) {
      // Paid, but the gateway flags it (SSLCommerz risk level 1): staff see it in the order's history
      await this.gateways.audit(
        tx,
        attempt.consumer_id,
        {},
        'payment.risk_flagged',
        attempt.id,
        {
          sale_id: attempt.sale_id,
          gateway: adapter.id,
          note: verified.riskNote,
        },
      );
    }
    // The order is now paid for: its server-side Purchase goes out, once (Step 10)
    if (recorded.recorded && recorded.paymentStatus === 'paid') {
      await this.conversions.releaseAfterPayment(
        tx,
        attempt.consumer_id,
        attempt.sale_id,
      );
    }
    const updated = await tx.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        ...base,
        status: 'PAID',
        gateway_txn_id: txn,
        verified_at: new Date(),
        // Money was taken, but the order could not take it (cancelled, paid another way): staff must refund it
        failure_reason: recorded.recorded ? null : recorded.reason,
      },
    });
    await this.gateways.audit(
      tx,
      attempt.consumer_id,
      {},
      recorded.recorded ? 'payment.paid' : 'payment.paid_unrecorded',
      attempt.id,
      {
        sale_id: attempt.sale_id,
        gateway: adapter.id,
        amount: twoDecimals(paidCents / 100),
        ...(recorded.recorded ? {} : { reason: recorded.reason }),
      },
    );
    return this.done(
      updated,
      recorded.recorded
        ? null
        : 'The payment was received but the order could not take it. The shop will refund you.',
    );
  }

  /** The customer's browser came back (storefront `/pay/return/<gateway>/<attempt>`) */
  async handleReturn(
    consumerId: number,
    gatewaySlug: string,
    attemptId: string,
    params: Record<string, unknown>,
  ) {
    const { attempt, adapter } = await this.attemptOf(
      consumerId,
      gatewaySlug,
      attemptId,
    );
    const callback = adapter.handleCallback(params);
    // A return that names another transaction than this attempt's is not used as a hint
    const trusted =
      callback.tranId === undefined || callback.tranId === attempt.id;
    const result = await this.settle(
      attempt.id,
      trusted
        ? { status: callback.hint, gatewayRef: callback.gatewayRef }
        : undefined,
      { source: 'RETURN' },
    );
    return this.publicView(attempt.consumer_id, result, attempt.id);
  }

  /** What the storefront may show: the order number, the amount and a plain state, nothing about the gateway */
  async publicView(
    consumerId: number,
    result: SettleResult,
    attemptId: string,
  ) {
    const sale = await this.prisma.sale.findFirstOrThrow({
      where: { id: result.saleId, consumer_id: consumerId },
      select: { sale_number: true, total_amount: true },
    });
    // Closed after a claimed success that was never confirmed: we cannot say it failed
    const unconfirmed = result.status === 'EXPIRED' && result.claimed === true;
    const state: 'PAID' | 'PENDING' | 'FAILED' | 'CANCELLED' = result.paid
      ? 'PAID'
      : unconfirmed
        ? 'PENDING'
        : result.status === 'CANCELLED'
          ? 'CANCELLED'
          : result.status === 'FAILED' || result.status === 'EXPIRED'
            ? 'FAILED'
            : 'PENDING';
    const held =
      !result.paid && (await this.payHeld(consumerId, result.saleId));
    return {
      attempt_id: attemptId,
      order_number: sale.sale_number,
      // The browser's Purchase event uses the server's id, so Meta counts it once
      purchase_event_id: purchaseEventId(consumerId, result.saleId),
      total: twoDecimals(Number(sale.total_amount)),
      currency: 'BDT' as const,
      status: state,
      message:
        state === 'PAID'
          ? null
          : unconfirmed
            ? PAYMENT_UNCONFIRMED_TEXT
            : (result.message ??
              (state === 'CANCELLED'
                ? 'You cancelled the payment.'
                : state === 'FAILED'
                  ? 'The payment did not go through.'
                  : PAYMENT_PENDING_TEXT)),
      can_retry: (state === 'FAILED' || state === 'CANCELLED') && !held,
      pay_again_blocked: held,
    };
  }

  /** The shop and gateway a notification address belongs to; null for an unknown, rotated or other gateway's token */
  async noticeShop(slug: string, token: string) {
    const adapter = adapterBySlug(slug);
    if (!adapter || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const row = await this.prisma.storePaymentGateway.findFirst({
      where: { webhook_token: token, gateway: adapter.prismaId },
      select: { consumer_id: true },
    });
    return row ? { adapter, row } : null;
  }

  /** Writes a notification that is about no payment (a subscription confirmation) to the webhook log */
  async logNotice(
    consumerId: number,
    gateway: PaymentGatewayAdapter,
    ip: string | null,
    body: Record<string, string | boolean>,
  ) {
    await this.prisma.paymentWebhookLog.create({
      data: {
        consumer_id: consumerId,
        gateway: gateway.prismaId,
        ip,
        body,
      },
    });
  }

  /** An IPN / webhook call (`/public/pay/<gateway>/<token>/ipn`): logged, then treated as a hint like the return */
  async handleIpn(
    slug: string,
    token: string,
    params: Record<string, unknown>,
    ip: string | null,
  ): Promise<boolean> {
    const shop = await this.noticeShop(slug, token);
    if (!shop) return false;
    const { adapter, row } = shop;
    const callback = adapter.handleCallback(params);
    // The shop's own attempt, by our id, or (PortWallet's IPN names only its invoice) by the reference we stored at start
    const attempt =
      callback.tranId && isAttemptId(callback.tranId)
        ? await this.prisma.paymentAttempt.findFirst({
            where: {
              id: callback.tranId,
              consumer_id: row.consumer_id,
              gateway: adapter.prismaId,
            },
          })
        : !callback.tranId && callback.gatewayRef
          ? await this.prisma.paymentAttempt.findFirst({
              where: {
                gateway_ref: callback.gatewayRef,
                consumer_id: row.consumer_id,
                gateway: adapter.prismaId,
              },
            })
          : null;
    const log = await this.prisma.paymentWebhookLog.create({
      data: {
        consumer_id: row.consumer_id,
        gateway: adapter.prismaId,
        attempt_id: attempt?.id ?? null,
        ip,
        body: redact(params) as Prisma.InputJsonValue,
      },
    });
    if (attempt && !(await this.closedAskedTooOften(attempt))) {
      const result = await this.settle(
        attempt.id,
        { status: callback.hint, gatewayRef: callback.gatewayRef },
        { source: 'IPN' },
      );
      await this.prisma.paymentWebhookLog.update({
        where: { id: log.id },
        data: { verified: result.paid },
      });
    }
    return true;
  }

  /** A closed attempt is asked about again for a notice only so often: repeats cannot make us call the gateway without end */
  private async closedAskedTooOften(attempt: PaymentAttempt) {
    if (isOpen(attempt.status)) return false;
    const asked = await this.prisma.paymentCheck.count({
      where: {
        attempt_id: attempt.id,
        source: 'IPN',
        checked_at: { gt: new Date(Date.now() - 3_600_000) },
      },
    });
    return asked >= CLOSED_IPN_CHECKS_PER_HOUR;
  }

  /**
   * The recheck schedule (PLAN 13.2 step 7, `RECHECK_AFTER_MS`): customers who closed the browser, payments still pending on
   * the return, and gateways with no IPN. An attempt is due when a point of the schedule has passed since its last scheduled
   * check, so return, IPN and staff checks never delay it, and after a job outage the missed points make one check, not
   * several. An attempt still unpaid after the last point expires; its order stays PENDING for staff (or the hold-expiry rule).
   */
  async reconcile(now = new Date(), batch = 100) {
    const utc = (time: number) =>
      Prisma.sql`(${new Date(time)}::timestamptz AT TIME ZONE 'UTC')`;
    const points = Prisma.join(
      RECHECK_AFTER_MS.map((ms) => Prisma.sql`${ms / 1000}::int`),
    );
    const due = await this.prisma.$queryRaw<
      { id: string; created_at: Date }[]
    >`SELECT a."id", a."created_at" FROM "payment_attempts" a
      WHERE a."status"::text IN (${Prisma.join([...OPEN])})
        AND a."created_at" <= ${utc(now.getTime() - RECHECK_AFTER_MS[0])}
        AND (a."created_at" <= ${utc(now.getTime() - RECONCILE_WINDOW_MS)}
          OR EXISTS (
            SELECT 1 FROM unnest(ARRAY[${points}]) AS point(secs)
            WHERE a."created_at" + make_interval(secs => point.secs) <= ${utc(now.getTime())}
              AND (a."last_scheduled_check_at" IS NULL
                OR a."last_scheduled_check_at" < a."created_at" + make_interval(secs => point.secs))
          ))
      ORDER BY a."created_at" ASC
      LIMIT ${batch}`;
    let paid = 0;
    let expired = 0;
    let failed = 0;
    for (const item of due) {
      try {
        const result = await this.settle(item.id, undefined, {
          source: 'RECHECK',
          at: now,
          scheduled: true,
        });
        if (result.paid) paid++;
        else if (
          now.getTime() - item.created_at.getTime() >= RECONCILE_WINDOW_MS &&
          isOpen(result.status)
        ) {
          const changed = await this.prisma.paymentAttempt.updateMany({
            where: { id: item.id, status: { in: [...OPEN] } },
            data: { status: 'EXPIRED', last_checked_at: now },
          });
          expired += changed.count;
        }
      } catch (error) {
        failed++;
        this.logger.error(
          `Reconcile failed for attempt ${item.id}: ${(error as Error).name}`,
        );
      }
    }
    return { checked: due.length, paid, expired, failed };
  }

  /** Webhook log rows older than 30 days are deleted (PLAN 13.5) */
  async purgeOldWebhookLogs(now = new Date()) {
    const result = await this.prisma.paymentWebhookLog.deleteMany({
      where: { received_at: { lt: new Date(now.getTime() - 30 * 86_400_000) } },
    });
    return { deleted: result.count };
  }

  /** The history of checks is deleted after 90 days (D-102) */
  async purgeOldChecks(now = new Date()) {
    const result = await this.prisma.paymentCheck.deleteMany({
      where: {
        checked_at: {
          lt: new Date(now.getTime() - CHECK_HISTORY_DAYS * 86_400_000),
        },
      },
    });
    return { deleted: result.count };
  }

  adapterFor(slug: string): PaymentGatewayAdapter | null {
    return adapterBySlug(slug);
  }
}
