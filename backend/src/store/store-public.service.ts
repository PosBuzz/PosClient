import { Injectable, NotFoundException } from '@nestjs/common';
import { FeatureService } from '../common/features/feature.service';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeHost } from './store-host';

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

  /** The shop facts a storefront page and checkout need that are public by nature: name, currency, delivery and payment choices */
  async config(rawHost: string) {
    const resolved = await this.resolve(rawHost);
    const [consumer, delivery, methods] = await Promise.all([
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
        select: { method: true, instructions: true },
      }),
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
      payment_methods: methods,
    };
  }
}
