import { Injectable, Logger } from '@nestjs/common';
import { ConversionStatus } from '@prisma/client';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { purchaseEvent, sendToMeta } from './meta-capi';
import { openCapiToken } from './tracking-secret';
import { asQty } from '../../common/utils/quantity';

/** Meta refuses events older than seven days */
export const CONVERSION_MAX_AGE_MS = 7 * 24 * 3_600_000;

/** Thrown for a failure worth retrying; the queue backs off and calls again */
export class ConversionRetryError extends Error {}

export type SendOutcome = {
  status: ConversionStatus | 'MISSING';
  reason?: string;
};

/**
 * Sends one queued Purchase to the Conversions API (worker, queue `conversion.send`). Only a PENDING row is sent, so a job
 * delivered twice sends nothing the second time; were two deliveries ever to overlap, both carry the same `event_id` and
 * Meta counts one.
 */
@Injectable()
export class ConversionSenderService {
  private readonly logger = new Logger(ConversionSenderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly features: FeatureService,
  ) {}

  async send(
    consumerId: number,
    conversionId: number,
    options: { lastAttempt: boolean; now?: Date },
  ): Promise<SendOutcome> {
    const now = options.now ?? new Date();
    const row = await this.prisma.conversionEvent.findFirst({
      where: { id: conversionId, consumer_id: consumerId },
      include: {
        sale: {
          select: {
            sale_number: true,
            customer_name: true,
            customer_phone: true,
            customer_email: true,
            deleted_at: true,
            online_order_status: true,
            online_order_meta: { select: { fbp: true, fbc: true } },
            items: {
              select: { variant_id: true, quantity: true, line_total: true },
              orderBy: { id: 'asc' },
            },
          },
        },
      },
    });
    if (!row) return { status: 'MISSING' };
    if (row.status !== 'PENDING') return { status: row.status };

    const skip = (reason: string) => this.finish(row.id, 'SKIPPED', reason);
    const eventTime = row.event_time ?? row.created_at;
    if (now.getTime() - eventTime.getTime() > CONVERSION_MAX_AGE_MS) {
      return skip('Too old to send: Meta takes events up to 7 days.');
    }
    if (
      row.sale.deleted_at ||
      ['CANCELLED', 'RETURNED'].includes(row.sale.online_order_status ?? '')
    ) {
      return skip('The order was cancelled before the event was sent.');
    }
    const settings = await this.prisma.storeTrackingSetting.findUnique({
      where: { consumer_id: consumerId },
    });
    if (
      !settings?.meta_enabled ||
      !settings.meta_pixel_id ||
      !settings.capi_token_enc ||
      !(await this.features.has(consumerId, FEATURE_KEYS.onlineStore))
    ) {
      return skip('The Conversions API is switched off for this shop.');
    }
    const baseUrl = this.config.metaGraphUrl;
    if (!baseUrl) {
      return skip('This server is not set up to send events to Meta.');
    }
    let token: string;
    try {
      token = openCapiToken(
        settings.capi_token_enc,
        this.config.paymentEncryptionKey,
        consumerId,
      );
    } catch {
      return this.finish(
        row.id,
        'FAILED',
        'The saved access token cannot be read. Please enter it again.',
      );
    }

    const result = await sendToMeta({
      baseUrl,
      pixelId: settings.meta_pixel_id,
      accessToken: token,
      testEventCode: settings.meta_test_event_code,
      events: [
        purchaseEvent({
          eventId: row.event_id,
          eventTime,
          sourceUrl: row.source_url,
          orderNumber: row.sale.sale_number,
          value: Number(row.value),
          items: row.sale.items.map((item) => ({
            variantId: item.variant_id,
            qty: asQty(item.quantity),
            unitPrice:
              Math.round(
                (Number(item.line_total) / Math.max(1, asQty(item.quantity))) *
                  100,
              ) / 100,
          })),
          customer: {
            name: row.sale.customer_name,
            phone: row.sale.customer_phone,
            email: row.sale.customer_email,
          },
          clientIp: row.client_ip,
          userAgent: row.client_user_agent,
          fbp: row.sale.online_order_meta?.fbp ?? null,
          fbc: row.sale.online_order_meta?.fbc ?? null,
        }),
      ],
    });
    if (result.ok) {
      await this.prisma.conversionEvent.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: {
          status: 'SENT',
          sent_at: new Date(),
          attempts: { increment: 1 },
          last_error: null,
          client_ip: null,
          client_user_agent: null,
        },
      });
      return { status: 'SENT' };
    }
    this.logger.warn(`Conversion ${row.id}: ${result.reason}`);
    if (result.retryable && !options.lastAttempt) {
      await this.prisma.conversionEvent.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 }, last_error: result.reason },
      });
      throw new ConversionRetryError(result.reason);
    }
    return this.finish(row.id, 'FAILED', result.reason);
  }

  /** A final state; the visitor's address and browser are dropped with it */
  private async finish(
    id: number,
    status: 'SKIPPED' | 'FAILED',
    reason: string,
  ): Promise<SendOutcome> {
    await this.prisma.conversionEvent.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status,
        last_error: reason,
        client_ip: null,
        client_user_agent: null,
        ...(status === 'FAILED' ? { attempts: { increment: 1 } } : {}),
      },
    });
    return { status, reason };
  }
}
