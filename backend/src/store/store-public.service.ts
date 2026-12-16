import { Injectable, NotFoundException } from '@nestjs/common';
import { FeatureService } from '../common/features/feature.service';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeHost } from './store-host';
import { previewTokenMatches } from './store-preview';
import { StoreImage, toStoreImage } from './store-image';
import { siteMediaIds } from './store-site-media';
import { PaymentPipelineService } from './payments/payment-pipeline.service';
import { publicTracking } from './tracking/tracking-settings.service';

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
   * Whether a host is a shop's own address that is really ours to serve: a custom domain that is Live, not switched off by
   * a super-admin, of a shop that still exists. This is the question the web server asks before it lets an unknown name
   * through to the storefront (deploy/nginx/posbuzz-store.conf), so it must be at least as strict as `resolve`. The free
   * addresses are not asked about: they have their own server blocks.
   */
  async isKnownCustomHost(rawHost: string): Promise<boolean> {
    const host = normalizeHost(rawHost);
    if (!host) return false;
    const domain = await this.prisma.storeDomain.findFirst({
      where: {
        hostname: host,
        kind: 'CUSTOM',
        status: 'LIVE',
        suspended_at: null,
        consumer: { deleted_at: null, store: { isNot: null } },
      },
      select: { id: true },
    });
    return domain !== null;
  }

  /**
   * The shop behind a host: its id, the host the shop wants visitors on (the primary one), the store status and, only while
   * the store is LIVE, the published version. A shop whose plan lost the feature reads SUSPENDED at once, before any
   * background sweep ran. An unknown host, a deleted shop or a shop with no store is the same 404, and so is a custom
   * domain that is not Live or was switched off by a super-admin: only a host that is really ours answers (PLAN 4.3).
   * A valid `previewToken` shows the draft site instead of the published one (PLAN 11) and never makes the site indexable.
   */
  async resolve(rawHost: string, previewToken?: string) {
    const host = normalizeHost(rawHost);
    const domain = host
      ? await this.prisma.storeDomain.findUnique({
          where: { hostname: host },
          select: {
            consumer_id: true,
            is_primary: true,
            kind: true,
            status: true,
            suspended_at: true,
          },
        })
      : null;
    const store =
      domain &&
      !domain.suspended_at &&
      (domain.kind === 'SUBDOMAIN' || domain.status === 'LIVE')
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
    const hasFeature = await this.features.has(
      store.consumer_id,
      FEATURE_KEYS.onlineStore,
    );
    // A custom address works only while the plan includes custom domains; otherwise visitors are sent to the free address
    const customAllowed = await this.features.has(
      store.consumer_id,
      FEATURE_KEYS.onlineStoreCustomDomains,
    );
    const primary = await this.primaryHost(store.consumer_id, customAllowed);
    const primaryHost = primary ?? host;
    const status = hasFeature ? store.status : 'SUSPENDED';
    const previewing =
      status !== 'SUSPENDED' &&
      previewTokenMatches(previewToken, store.preview_token_hash);
    const draft = previewing
      ? await this.prisma.storefrontVersion.findFirst({
          where: { consumer_id: store.consumer_id, status: 'DRAFT' },
          select: { id: true, published_at: true, data: true },
        })
      : null;
    const version = previewing
      ? (draft ?? store.published_version)
      : status === 'LIVE'
        ? store.published_version
        : null;
    // Tags load only on a live, public site: never in a preview, never for a closed or suspended shop
    const tracking =
      status === 'LIVE' && !previewing
        ? publicTracking(
            await this.prisma.storeTrackingSetting.findUnique({
              where: { consumer_id: store.consumer_id },
            }),
          )
        : null;
    return {
      shop_id: store.consumer_id,
      host,
      primary_host: primaryHost,
      is_primary_host: primaryHost === host,
      status,
      currency: store.currency,
      preview: previewing,
      tracking,
      seo: {
        // Search engines may index only a live, public, non-preview site
        indexable:
          status === 'LIVE' && store.allow_search_engines && !previewing,
        search_console_token: store.search_console_token,
        local_business: store.local_business_markup,
      },
      published_version: version
        ? {
            id: version.id,
            published_at: version.published_at,
            data: version.data,
          }
        : null,
    };
  }

  /** The host visitors belong on: the primary one when it is served (Live custom domain, or the free one), else the free address */
  private async primaryHost(consumerId: number, customAllowed: boolean) {
    const rows = await this.prisma.storeDomain.findMany({
      where: {
        consumer_id: consumerId,
        OR: [{ is_primary: true }, { kind: 'SUBDOMAIN' }],
      },
      select: {
        hostname: true,
        kind: true,
        is_primary: true,
        status: true,
        suspended_at: true,
      },
    });
    const main = rows.find((r) => r.is_primary);
    const servable =
      main &&
      !main.suspended_at &&
      (main.kind === 'SUBDOMAIN' || (customAllowed && main.status === 'LIVE'));
    return (
      (servable ? main : rows.find((r) => r.kind === 'SUBDOMAIN'))?.hostname ??
      null
    );
  }

  /**
   * What `GET /public/store/resolve` answers: `resolve`, plus the pictures the published version names as
   * `published_version.media[id]`. Only the shop's own pictures are resolved, whatever the version data says.
   */
  async site(rawHost: string, previewToken?: string) {
    const resolved = await this.resolve(rawHost, previewToken);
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
        select: {
          company_name: true,
          logo: true,
          phone: true,
          address: true,
        },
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
    const markup = await this.prisma.store.findUnique({
      where: { consumer_id: resolved.shop_id },
      select: { local_business_markup: true },
    });
    return {
      shop_name: consumer.company_name,
      logo: consumer.logo,
      // The address and phone go out only when the owner asked for LocalBusiness data (SEO & Google tab)
      business: markup?.local_business_markup
        ? { phone: consumer.phone, address: consumer.address }
        : null,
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
