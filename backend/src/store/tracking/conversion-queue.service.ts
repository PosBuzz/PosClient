import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { OutboxService } from '../../outbox/outbox.service';
import { purchaseEventId } from './purchase-event';

type Tx = Prisma.TransactionClient;

/**
 * Queues the server-side Purchase of a web order, inside the transaction that made it true: the order itself, or the
 * verified online payment. One row per sale (unique), so it is queued once; the outbox carries it to the worker, which
 * retries. Nothing is queued for a visitor who did not accept tracking, or a shop without the Conversions API.
 */
@Injectable()
export class ConversionQueueService {
  constructor(
    private readonly outbox: OutboxService,
    private readonly features: FeatureService,
  ) {}

  /** Whether the shop sends server events now; read before the order's transaction starts */
  async enabled(
    db: Pick<Tx, 'storeTrackingSetting'>,
    consumerId: number,
  ): Promise<boolean> {
    const row = await db.storeTrackingSetting.findUnique({
      where: { consumer_id: consumerId },
      select: { meta_enabled: true, capi_token_enc: true },
    });
    return (
      Boolean(row?.meta_enabled && row.capi_token_enc) &&
      (await this.features.has(consumerId, FEATURE_KEYS.onlineStore))
    );
  }

  /**
   * Records the Purchase of a new web order. `awaitingPayment` (online gateway orders) holds it until
   * `releaseAfterPayment`; the others are queued at once.
   */
  async record(
    tx: Tx,
    input: {
      consumerId: number;
      saleId: number;
      value: Prisma.Decimal | string | number;
      awaitingPayment: boolean;
      sourceUrl: string | null;
      clientIp: string | null;
      userAgent: string | null;
    },
  ): Promise<void> {
    const row = await tx.conversionEvent.create({
      data: {
        consumer_id: input.consumerId,
        sale_id: input.saleId,
        event_id: purchaseEventId(input.consumerId, input.saleId),
        status: input.awaitingPayment ? 'WAITING' : 'PENDING',
        value: input.value,
        event_time: input.awaitingPayment ? null : new Date(),
        source_url: input.sourceUrl,
        client_ip: input.clientIp,
        client_user_agent: input.userAgent?.slice(0, 500) ?? null,
      },
      select: { id: true },
    });
    if (!input.awaitingPayment) {
      await this.announce(tx, input.consumerId, input.saleId, row.id);
    }
  }

  /**
   * The gateway confirmed the money: queues the waiting Purchase. The conditional update means that however many
   * callers arrive (IPN, return, reconcile), only the one that moves the row from WAITING announces it.
   */
  async releaseAfterPayment(
    tx: Tx,
    consumerId: number,
    saleId: number,
  ): Promise<boolean> {
    const moved = await tx.conversionEvent.updateMany({
      where: { consumer_id: consumerId, sale_id: saleId, status: 'WAITING' },
      data: { status: 'PENDING', event_time: new Date() },
    });
    if (!moved.count) return false;
    const row = await tx.conversionEvent.findUniqueOrThrow({
      where: { sale_id: saleId },
      select: { id: true },
    });
    await this.announce(tx, consumerId, saleId, row.id);
    return true;
  }

  private async announce(
    tx: Tx,
    consumerId: number,
    saleId: number,
    conversionId: number,
  ) {
    await this.outbox.record(tx, {
      consumerId,
      type: 'conversion.purchase',
      aggregateId: saleId,
      payload: { sale_id: saleId, conversion_id: conversionId },
      idempotencyKey: `conversion.purchase:${saleId}`,
    });
  }
}
