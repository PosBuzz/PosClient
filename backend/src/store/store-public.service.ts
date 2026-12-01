import { Injectable, NotFoundException } from '@nestjs/common';
import { FeatureService } from '../common/features/feature.service';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeHost } from './store-host';
import { StoreImage, toStoreImage } from './store-image';
import { siteMediaIds } from './store-site-media';
import { PaymentPipelineService } from './payments/payment-pipeline.service';

export const STORE_NOT_FOUND = 'Store not found.';

/**
 * What the public API tells the storefront about a host (docs/online-store/PLAN.md section 4.4). The host must already be
 * trusted (`StoreSignatureGuard`); nothing here accepts a shop id from the caller.
 */
@Injectable()
export class StorePublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly features: FeatureService,
    private readonly appConfig: ConfigService,
    private readonly payments: PaymentPipelineService,
  ) {}

  /**
   * The shop behind a host: its id, the host the shop wants visitors on (the primary one), the store status and, only while
   * the store is LIVE, the published version. A shop whose plan lost the feature reads SUSPENDED at once, before any
   * background sweep ran. An unknown host, a deleted shop or a shop with no store is the same 404.
   */
  async resolve(rawHost: string) {
    const host = normalizeHost(rawHost);
    const domain = host
      ? await this.prisma.storeDomain.findUnique({
          where: { hostname: host },
          select: { consumer_id: true, is_primary: true },
        })
      : null;
    const store = domain
      ? await this.prisma.store.findUnique({
          where: { consumer_id: domain.consumer_id },
          include: {
            consumer: { select: { deleted_at: true } },
            published_version: {
              select: { id: true, published_at: true, data: true },
            },
          },
        })
      : null;
    if (!host || !domain || !store || store.consumer.deleted_at) {
      throw new NotFoundException(STORE_NOT_FOUND);
    }
    const primary = await this.prisma.storeDomain.findFirst({
      where: { consumer_id: store.consumer_id, is_primary: true },
      select: { hostname: true },
    });
    const hasFeature = await this.features.has(
      store.consumer_id,
      FEATURE_KEYS.onlineStore,
    );
    const status = hasFeature ? store.status : 'SUSPENDED';
    return {
      shop_id: store.consumer_id,
      host,
      primary_host: primary?.hostname ?? host,
      is_primary_host: domain.is_primary,
      status,
      currency: store.currency,
      published_version:
        status === 'LIVE' && store.published_version
          ? {
              id: store.published_version.id,
              published_at: store.published_version.published_at,
              data: store.published_version.data,
            }
          : null,
    };
  }

  /**
   * What `GET /public/store/resolve` answers: `resolve`, plus the pictures the published version names as
   * `published_version.media[id]`. Only the shop's own pictures are resolved, whatever the version data says.
   */
  async site(rawHost: string) {
    const resolved = await this.resolve(rawHost);
    const version = resolved.published_version;
    if (!version) return { ...resolved, published_version: null };
    const ids = siteMediaIds(version.data);
    const rows = ids.length
      ? await this.prisma.storeMedia.findMany({
          where: { id: { in: ids }, consumer_id: resolved.shop_id },
        })
      : [];
    const media: Record<string, StoreImage> = {};
    for (const row of rows) {
      media[row.id] = toStoreImage(row, this.appConfig.cloudinaryCloudName);
    }
    return { ...resolved, published_version: { ...version, media } };
  }

  /** The shop facts a storefront page and checkout need that are public by nature: name, currency, delivery and payment choices */
  async config(rawHost: string) {
    const resolved = await this.resolve(rawHost);
    const [consumer, delivery, methods, gateways] = await Promise.all([
      this.prisma.consumer.findUniqueOrThrow({
        where: { id: resolved.shop_id },
        select: { company_name: true, logo: true },
      }),
      this.prisma.storeDeliverySetting.findUnique({
        where: { consumer_id: resolved.shop_id },
      }),
      this.prisma.storePaymentMethod.findMany({
        where: { consumer_id: resolved.shop_id, enabled: true },
        orderBy: { position: 'asc' },
        select: { method: true, instructions: true, account_number: true },
      }),
      this.payments.availableGateways(resolved.shop_id),
    ]);
    return {
      shop_name: consumer.company_name,
      logo: consumer.logo,
      status: resolved.status,
      currency: resolved.currency,
      delivery: delivery && {
        inside_dhaka: Number(delivery.inside_dhaka),
        outside_dhaka: Number(delivery.outside_dhaka),
        free_over:
          delivery.free_over === null ? null : Number(delivery.free_over),
        free_over_scope: delivery.free_over_scope,
        few_left_threshold: delivery.few_left_threshold,
      },
      payment_methods: [
        ...methods.map((m) => ({
          method: m.method,
          instructions: m.instructions,
          // The number a customer sends money to is public by nature; only manual methods have one
          ...(m.method === 'MANUAL_BKASH' || m.method === 'MANUAL_NAGAD'
            ? { account_number: m.account_number }
            : {}),
        })),
        ...gateways.map(({ row, adapter }) => ({
          method: 'ONLINE' as const,
          gateway: adapter.id,
          label: row.display_name || adapter.label,
          instructions: row.instructions,
          // A gateway still in Sandbox takes no real money: the page says so
          test_mode: row.mode === 'SANDBOX',
        })),
      ],
    };
  }
}
