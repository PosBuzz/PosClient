import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, StoreDomain } from '@prisma/client';
import { ConfigService } from '../../config/config.service';
import { FeatureService } from '../../common/features/feature.service';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { PrismaService } from '../../prisma/prisma.service';
import { writeStoreAudit } from '../store-provisioning';
import { StorefrontRevalidateService } from '../storefront-revalidate.service';
import {
  CLOUDFLARE_HOSTNAMES,
  CloudflareError,
  CloudflareHostnamesPort,
  CustomHostname,
  stateOf,
} from './cloudflare-hostnames';
import { checkCustomHostname, dnsInstructions } from './store-domain-rules';
import {
  fromStored,
  promoteSubdomain,
  setPrimary,
  StoreDomainSyncService,
  toStored,
} from './store-domain-sync.service';

/** Shops may connect at most this many addresses, whatever the plan says (abuse protection, PLAN 9) */
export const MAX_CUSTOM_DOMAINS = 5;
/** New addresses a shop may add in an hour, counting the ones it removed again */
export const MAX_DOMAIN_ADDS_PER_HOUR = 5;
/**
 * Cloudflare answers a new hostname with the ownership record only; the certificate records follow about a second later
 * (measured against the real API, 2026-12-15). Adding waits for them with these pauses, in milliseconds, so the shop sees
 * every record to add on the first screen. Zero pauses in tests.
 */
export const CERT_RECORDS_WAITS_MS: readonly number[] =
  process.env.NODE_ENV === 'test' ? [0, 0, 0] : [1000, 1500, 2500];
export const DOMAIN_STATUS_TEXT: Record<StoreDomain['status'], string> = {
  WAITING_DNS: 'Waiting for DNS',
  CHECKING: 'Checking',
  LIVE: 'Live',
  NEEDS_ATTENTION: 'Needs attention',
};

const SUSPENDED_TEXT =
  'This address was switched off by PosBuzz. Please contact support.';

export interface DomainActor {
  userId?: number | null;
  ip?: string | null;
}

/**
 * A shop's own website addresses (docs/online-store/PLAN.md 4.3): adding one at Cloudflare for SaaS, watching it go from
 * Waiting for DNS to Live, choosing the main address and removing one. Everything the shop may do lives here; the controller
 * only checks the plan feature and the permission.
 */
@Injectable()
export class StoreDomainsService {
  private readonly logger = new Logger(StoreDomainsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly features: FeatureService,
    @Inject(CLOUDFLARE_HOSTNAMES)
    private readonly cloudflare: CloudflareHostnamesPort | null,
    private readonly sync: StoreDomainSyncService,
    private readonly revalidate: StorefrontRevalidateService,
  ) {}

  // ---- the shop's side ---------------------------------------------------------------------------------------------

  async list(consumerId: number) {
    const [rows, hasFeature, limit] = await Promise.all([
      this.prisma.storeDomain.findMany({
        where: { consumer_id: consumerId },
        orderBy: [{ is_primary: 'desc' }, { id: 'asc' }],
      }),
      this.features.has(consumerId, FEATURE_KEYS.onlineStoreCustomDomains),
      this.features.limit(consumerId, FEATURE_KEYS.onlineStoreCustomDomains),
    ]);
    const custom = rows.filter((r) => r.kind === 'CUSTOM').length;
    const allowed =
      limit === null ? MAX_CUSTOM_DOMAINS : Math.min(limit, MAX_CUSTOM_DOMAINS);
    return {
      cname_target: this.config.storeCnameTarget,
      available: this.cloudflare !== null,
      plan_allows: hasFeature,
      limit: hasFeature ? allowed : 0,
      can_add: hasFeature && this.cloudflare !== null && custom < allowed,
      domains: rows.map((row) => this.view(row)),
    };
  }

  private view(row: StoreDomain) {
    const suspended = row.suspended_at !== null;
    const status = suspended ? 'NEEDS_ATTENTION' : row.status;
    return {
      id: row.id,
      hostname: row.hostname,
      kind: row.kind,
      is_primary: row.is_primary,
      status,
      status_text: DOMAIN_STATUS_TEXT[status],
      suspended,
      reason: suspended ? SUSPENDED_TEXT : row.failure_reason,
      last_checked_at: row.last_checked_at,
      went_live_at: row.went_live_at,
      instructions:
        row.kind === 'CUSTOM' && !suspended && row.status !== 'LIVE'
          ? dnsInstructions(
              row.hostname,
              this.config.storeCnameTarget,
              fromStored(row.verification),
            )
          : null,
    };
  }

  private async rules() {
    return {
      baseDomain: this.config.storeBaseDomain,
      platformDomains: [
        ...this.config.storePlatformDomains,
        this.config.storeCnameTarget.split('.').slice(-2).join('.'),
      ],
    };
  }

  async add(consumerId: number, raw: unknown, actor: DomainActor) {
    if (!(await this.features.has(consumerId, FEATURE_KEYS.onlineStore))) {
      throw new ForbiddenException(
        "Your plan doesn't include the Online Store.",
      );
    }
    if (
      !(await this.features.has(
        consumerId,
        FEATURE_KEYS.onlineStoreCustomDomains,
      ))
    ) {
      throw new ForbiddenException(
        "Your plan doesn't include custom domains. Ask to change your plan to connect your own address.",
      );
    }
    const cloudflare = this.cloudflare;
    if (!cloudflare) {
      throw new ServiceUnavailableException(
        'Custom domains are not available yet. Please contact PosBuzz support.',
      );
    }
    const checked = checkCustomHostname(raw, await this.rules());
    if (!checked.ok) throw new BadRequestException(checked.message);

    const limit = await this.features.limit(
      consumerId,
      FEATURE_KEYS.onlineStoreCustomDomains,
    );
    const allowed =
      limit === null ? MAX_CUSTOM_DOMAINS : Math.min(limit, MAX_CUSTOM_DOMAINS);
    const count = await this.prisma.storeDomain.count({
      where: { consumer_id: consumerId, kind: 'CUSTOM' },
    });
    if (count >= allowed) {
      throw new ForbiddenException(
        allowed === 1
          ? 'Your plan allows one custom domain. Remove the current one first.'
          : `Your plan allows ${allowed} custom domains. Remove one first.`,
      );
    }
    const recent = await this.prisma.storeAuditLog.count({
      where: {
        consumer_id: consumerId,
        action: 'domain.added',
        created_at: { gte: new Date(Date.now() - 3600_000) },
      },
    });
    if (recent >= MAX_DOMAIN_ADDS_PER_HOUR) {
      throw new HttpException(
        'You added several addresses in the last hour. Please wait a little before adding another.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const taken = await this.prisma.storeDomain.findUnique({
      where: { hostname: checked.hostname },
      select: { id: true },
    });
    if (taken) throw this.alreadyConnected();

    let created: CustomHostname;
    try {
      created = await cloudflare.create(checked.hostname);
    } catch (error) {
      throw this.cloudflareFailure(error);
    }
    created = await this.withCertificateRecords(cloudflare, created);
    const state = stateOf(created);
    let row: StoreDomain;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const made = await tx.storeDomain.create({
          data: {
            consumer_id: consumerId,
            hostname: checked.hostname,
            kind: 'CUSTOM',
            cf_hostname_id: created.id,
            status: state.status,
            ssl_status: created.ssl.status,
            verification: toStored(created) as unknown as Prisma.InputJsonValue,
            failure_reason: state.reason,
            last_checked_at: new Date(),
          },
        });
        await writeStoreAudit(tx, {
          consumerId,
          userId: actor.userId,
          ip: actor.ip,
          action: 'domain.added',
          entity: 'domain',
          entityId: made.id,
          diff: { hostname: made.hostname },
        });
        return made;
      });
    } catch (error) {
      // Nothing may stay at Cloudflare that we do not know about
      await cloudflare.remove(created.id).catch(() => undefined);
      if ((error as { code?: string }).code === 'P2002') {
        throw this.alreadyConnected();
      }
      throw error;
    }
    return { ...(await this.list(consumerId)), added_id: row.id };
  }

  /**
   * A new hostname comes back with the ownership record but no certificate records. Reads it again after a short pause (at most
   * three times) so the first screen lists every record. A failed read is not an error here: the poller fills the rest in.
   */
  private async withCertificateRecords(
    cloudflare: CloudflareHostnamesPort,
    created: CustomHostname,
  ): Promise<CustomHostname> {
    let latest = created;
    if (latest.ssl.status === 'active') return latest;
    for (const pause of CERT_RECORDS_WAITS_MS) {
      if (latest.ssl.txt_records.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, pause));
      try {
        const read = await cloudflare.get(created.id);
        if (!read) break;
        latest = {
          ...read,
          ownership: read.ownership ?? latest.ownership,
        };
      } catch {
        break;
      }
    }
    return latest;
  }

  private alreadyConnected() {
    return new ConflictException(
      'This address is already connected to a shop. If it is yours, ask whoever added it to remove it, or contact PosBuzz support.',
    );
  }

  private cloudflareFailure(error: unknown): Error {
    if (error instanceof CloudflareError) {
      if (error.code === 'duplicate') return this.alreadyConnected();
      if (error.code === 'invalid') {
        return new BadRequestException(error.message);
      }
      this.logger.warn(`Cloudflare: ${error.code}: ${error.message}`);
      return new ServiceUnavailableException(error.message);
    }
    this.logger.error(`Cloudflare call failed: ${(error as Error).message}`);
    return new ServiceUnavailableException(
      'We could not reach the domain service. Please try again in a minute.',
    );
  }

  private async own(consumerId: number, id: number): Promise<StoreDomain> {
    const row = await this.prisma.storeDomain.findFirst({
      where: { id, consumer_id: consumerId },
    });
    if (!row) throw new NotFoundException('Domain not found.');
    return row;
  }

  /** "Check now": looks at Cloudflare at once instead of waiting for the poller */
  async recheck(consumerId: number, id: number) {
    const row = await this.own(consumerId, id);
    if (row.kind !== 'CUSTOM') {
      throw new BadRequestException('The free address needs no check.');
    }
    await this.sync.check(row, new Date());
    return this.list(consumerId);
  }

  async makePrimary(consumerId: number, id: number, actor: DomainActor) {
    const row = await this.own(consumerId, id);
    if (row.suspended_at) throw new BadRequestException(SUSPENDED_TEXT);
    if (row.kind === 'CUSTOM') {
      if (row.status !== 'LIVE') {
        throw new BadRequestException(
          'Only an address that is Live can be your main address.',
        );
      }
      if (
        !(await this.features.has(
          consumerId,
          FEATURE_KEYS.onlineStoreCustomDomains,
        ))
      ) {
        throw new ForbiddenException(
          "Your plan doesn't include custom domains.",
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await setPrimary(tx, consumerId, row.id);
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'domain.primary',
        entity: 'domain',
        entityId: row.id,
        diff: { hostname: row.hostname },
      });
    });
    return this.list(consumerId);
  }

  async remove(consumerId: number, id: number, actor: DomainActor) {
    const row = await this.own(consumerId, id);
    if (row.kind !== 'CUSTOM') {
      throw new BadRequestException('The free address cannot be removed.');
    }
    if (row.cf_hostname_id && this.cloudflare) {
      try {
        await this.cloudflare.remove(row.cf_hostname_id);
      } catch (error) {
        throw this.cloudflareFailure(error);
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.storeDomain.delete({ where: { id: row.id } });
      if (row.is_primary) await promoteSubdomain(tx, consumerId);
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'domain.removed',
        entity: 'domain',
        entityId: row.id,
        diff: { hostname: row.hostname },
      });
    });
    void this.revalidate.trigger(consumerId, [row.hostname]);
    return this.list(consumerId);
  }

  // ---- the super-admin's side ---------------------------------------------------------------------------------------

  async adminList(query: {
    search?: string;
    status?: StoreDomain['status'] | 'SUSPENDED';
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const where: Prisma.StoreDomainWhereInput = { kind: 'CUSTOM' };
    if (query.status === 'SUSPENDED') where.suspended_at = { not: null };
    else if (query.status) where.status = query.status;
    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { hostname: { contains: search.toLowerCase() } },
        {
          consumer: { company_name: { contains: search, mode: 'insensitive' } },
        },
        { consumer: { subdomain: { contains: search.toLowerCase() } } },
      ];
    }
    const [total, rows, counts] = await Promise.all([
      this.prisma.storeDomain.count({ where }),
      this.prisma.storeDomain.findMany({
        where,
        orderBy: [{ id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          consumer: {
            select: { id: true, company_name: true, subdomain: true },
          },
        },
      }),
      this.prisma.storeDomain.groupBy({
        by: ['status'],
        where: { kind: 'CUSTOM' },
        _count: { _all: true },
      }),
    ]);
    const suspendedCount = await this.prisma.storeDomain.count({
      where: { kind: 'CUSTOM', suspended_at: { not: null } },
    });
    return {
      total,
      page,
      limit,
      counts: {
        ...Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
        SUSPENDED: suspendedCount,
      },
      items: rows.map((row) => ({
        id: row.id,
        hostname: row.hostname,
        status: row.status,
        status_text: DOMAIN_STATUS_TEXT[row.status],
        is_primary: row.is_primary,
        failure_reason: row.failure_reason,
        last_checked_at: row.last_checked_at,
        went_live_at: row.went_live_at,
        created_at: row.created_at,
        suspended: row.suspended_at !== null,
        suspended_at: row.suspended_at,
        suspended_note: row.suspended_note,
        shop: {
          id: row.consumer.id,
          name: row.consumer.company_name,
          subdomain: row.consumer.subdomain,
        },
      })),
    };
  }

  async adminSuspend(id: number, adminId: number, note: string | undefined) {
    const row = await this.prisma.storeDomain.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Domain not found.');
    if (row.kind !== 'CUSTOM') {
      throw new BadRequestException(
        'Only a custom domain can be switched off here.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.storeDomain.update({
        where: { id },
        data: {
          suspended_at: new Date(),
          suspended_by: adminId,
          suspended_note: note?.trim() || null,
          is_primary: false,
        },
      });
      if (row.is_primary) await promoteSubdomain(tx, row.consumer_id);
      await writeStoreAudit(tx, {
        consumerId: row.consumer_id,
        action: 'domain.suspended',
        entity: 'domain',
        entityId: id,
        diff: { hostname: row.hostname, by_admin: adminId, note: note ?? null },
      });
    });
    void this.revalidate.trigger(row.consumer_id);
    return { success: true };
  }

  async adminResume(id: number, adminId: number) {
    const row = await this.prisma.storeDomain.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Domain not found.');
    await this.prisma.$transaction(async (tx) => {
      await tx.storeDomain.update({
        where: { id },
        data: { suspended_at: null, suspended_by: null, suspended_note: null },
      });
      await writeStoreAudit(tx, {
        consumerId: row.consumer_id,
        action: 'domain.resumed',
        entity: 'domain',
        entityId: id,
        diff: { hostname: row.hostname, by_admin: adminId },
      });
    });
    void this.revalidate.trigger(row.consumer_id);
    return { success: true };
  }
}
