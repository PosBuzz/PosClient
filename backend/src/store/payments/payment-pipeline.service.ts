import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PaymentAttempt, Prisma } from '@prisma/client';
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
} from './gateway-adapter';
import { PaymentGatewaysService } from './payment-gateways.service';
import { redact } from './redact';
import { recordOrderPayment } from './sale-payment-recorder';

/** A payment still open this long after it started is asked about again (the first time at 10 minutes, then hourly) */
export const RECONCILE_FIRST_AFTER_MS = 10 * 60_000;
export const RECONCILE_EVERY_MS = 60 * 60_000;
export const RECONCILE_WINDOW_MS = 24 * 3_600_000;

export const PAYMENT_PENDING_TEXT =
  'We have not received the payment yet. If you paid, it can take a few minutes: check your order, or contact the shop.';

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
}

const OPEN = ['CREATED', 'REDIRECTED'] as const;
const SETTLED = ['PAID', 'REFUNDED', 'PARTIAL_REFUNDED'] as const;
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
   * Asks the gateway about an attempt and records the answer. Safe to call any number of times, from the customer's return,
   * the IPN and the reconcile job together: the attempt row is locked, and a settled attempt is only reported.
   * `hint` is what the browser or IPN said; it chooses what to ask and never decides.
   */
  async settle(
    attemptId: string,
    hint?: { status: PayStatus; gatewayRef?: string },
    checkedAt = new Date(),
  ): Promise<SettleResult> {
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
        const done = (
          a: PaymentAttempt,
          message: string | null = null,
        ): SettleResult => ({
          status: a.status,
          saleId: a.sale_id,
          paid:
            (SETTLED as readonly string[]).includes(a.status) &&
            !a.failure_reason,
          message,
        });
        if (!(OPEN as readonly string[]).includes(attempt.status)) {
          return done(attempt);
        }

        const adapter = ADAPTERS[attempt.gateway];
        let verified;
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
          // The gateway could not be asked right now: nothing is decided, the reconcile job asks again
          await tx.paymentAttempt.update({
            where: { id: attemptId },
            data: { last_checked_at: checkedAt },
          });
          if (!(error instanceof GatewayError)) {
            this.logger.warn(
              `Payment check failed for attempt ${attemptId}: ${(error as Error).name}`,
            );
          }
          return done(
            attempt,
            error instanceof GatewayError
              ? error.message
              : PAYMENT_PENDING_TEXT,
          );
        }

        const base = {
          last_checked_at: checkedAt,
          raw_last: redact(verified.raw) as Prisma.InputJsonValue,
          gateway_ref: verified.gatewayRef ?? attempt.gateway_ref,
        };
        if (verified.status === 'PENDING') {
          const updated = await tx.paymentAttempt.update({
            where: { id: attemptId },
            data: base,
          });
          return done(updated, PAYMENT_PENDING_TEXT);
        }
        if (verified.status === 'CANCELLED' && verified.provisional) {
          const open = await tx.paymentAttempt.update({
            where: { id: attemptId },
            data: base,
          });
          return done(
            { ...open, status: 'CANCELLED' },
            'You cancelled the payment.',
          );
        }
        if (verified.status !== 'PAID') {
          const status =
            verified.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
          const updated = await tx.paymentAttempt.update({
            where: { id: attemptId },
            data: { ...base, status },
          });
          return done(
            updated,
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
          return done(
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
          return done(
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
        return done(
          updated,
          recorded.recorded
            ? null
            : 'The payment was received but the order could not take it. The shop will refund you.',
        );
      },
      { timeout: 45_000, maxWait: 10_000 },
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
    const state: 'PAID' | 'PENDING' | 'FAILED' | 'CANCELLED' = result.paid
      ? 'PAID'
      : result.status === 'CANCELLED'
        ? 'CANCELLED'
        : result.status === 'FAILED' || result.status === 'EXPIRED'
          ? 'FAILED'
          : 'PENDING';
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
          : (result.message ??
            (state === 'CANCELLED'
              ? 'You cancelled the payment.'
              : state === 'FAILED'
                ? 'The payment did not go through.'
                : PAYMENT_PENDING_TEXT)),
      can_retry: state === 'FAILED' || state === 'CANCELLED',
    };
  }

  /** An IPN / webhook call (`/public/pay/<gateway>/<token>/ipn`): logged, then treated as a hint like the return */
  async handleIpn(
    slug: string,
    token: string,
    params: Record<string, unknown>,
    ip: string | null,
  ): Promise<boolean> {
    const adapter = adapterBySlug(slug);
    if (!adapter || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return false;
    const row = await this.prisma.storePaymentGateway.findFirst({
      where: { webhook_token: token, gateway: adapter.prismaId },
      select: { consumer_id: true },
    });
    if (!row) return false;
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
    if (attempt) {
      const result = await this.settle(attempt.id, {
        status: callback.hint,
        gatewayRef: callback.gatewayRef,
      });
      await this.prisma.paymentWebhookLog.update({
        where: { id: log.id },
        data: { verified: result.paid },
      });
    }
    return true;
  }

  /**
   * Asks the gateway about attempts still open after 10 minutes, then hourly for 24 hours (PLAN 13.2 step 7): customers who
   * closed the browser, payments still pending on the return, and gateways with no IPN. An attempt still unpaid after the window expires; its order stays
   * PENDING for staff (or the hold-expiry rule).
   */
  async reconcile(now = new Date(), batch = 100) {
    // A check made before the 10-minute mark (the customer's return, an IPN) does not count as that first recheck,
    // so a payment the gateway records late is not left waiting for the hourly one
    const utc = (time: number) =>
      Prisma.sql`(${new Date(time)}::timestamptz AT TIME ZONE 'UTC')`;
    const due = await this.prisma.$queryRaw<
      { id: string; created_at: Date }[]
    >`SELECT "id", "created_at" FROM "payment_attempts"
      WHERE "status"::text IN (${Prisma.join([...OPEN])})
        AND "created_at" < ${utc(now.getTime() - RECONCILE_FIRST_AFTER_MS)}
        AND ("last_checked_at" IS NULL
          OR "last_checked_at" < "created_at" + make_interval(secs => ${RECONCILE_FIRST_AFTER_MS / 1000}::int)
          OR "last_checked_at" < ${utc(now.getTime() - RECONCILE_EVERY_MS)})
      ORDER BY "created_at" ASC
      LIMIT ${batch}`;
    let paid = 0;
    let expired = 0;
    let failed = 0;
    for (const item of due) {
      try {
        const result = await this.settle(item.id, undefined, now);
        if (result.paid) paid++;
        else if (
          now.getTime() - item.created_at.getTime() > RECONCILE_WINDOW_MS &&
          (OPEN as readonly string[]).includes(result.status)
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

  adapterFor(slug: string): PaymentGatewayAdapter | null {
    return adapterBySlug(slug);
  }
}
