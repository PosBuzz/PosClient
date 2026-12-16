import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, StoreDomain } from '@prisma/client';
import { loadEffectiveFeatures } from '../../common/features/entitlements';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { PrismaService } from '../../prisma/prisma.service';
import { writeStoreAudit } from '../store-provisioning';
import {
  CLOUDFLARE_HOSTNAMES,
  CloudflareError,
  CloudflareHostnamesPort,
  CustomHostname,
  DomainState,
  stateOf,
} from './cloudflare-hostnames';

type Tx = Prisma.TransactionClient;

/** A domain Cloudflare has not seen records for after this long needs attention */
export const WAITING_GIVE_UP_MS = 7 * 24 * 3600_000;
/** An address that never went Live and has needed attention this long is let go, so nobody holds a name they never proved */
export const CLAIM_EXPIRES_MS = 14 * 24 * 3600_000;

const MINUTE = 60_000;
/** How soon each state is looked at again; a fresh domain is looked at every minute, an old waiting one every five */
export function recheckAfterMs(
  status: StoreDomain['status'],
  ageMs: number,
): number {
  if (status === 'WAITING_DNS' || status === 'CHECKING') {
    return ageMs < 15 * MINUTE ? MINUTE : 5 * MINUTE;
  }
  if (status === 'NEEDS_ATTENTION') return 30 * MINUTE;
  return 60 * MINUTE;
}

export interface StoredVerification {
  ownership: { name: string; value: string } | null;
  ssl_txt_records: { name: string; value: string }[];
  errors: string[];
}

/**
 * What the shop is shown about a hostname. Cloudflare stops sending the ownership record once it has accepted it and drops the
 * certificate records once the certificate is active; the shop must keep seeing every record until the address is Live, so an
 * empty answer keeps what was stored before (`previous`) and the list never loses a line the shop is still adding.
 */
export const toStored = (
  h: CustomHostname,
  previous?: CustomHostname | null,
): StoredVerification => ({
  ownership: h.ownership ?? previous?.ownership ?? null,
  ssl_txt_records: h.ssl.txt_records.length
    ? h.ssl.txt_records
    : (previous?.ssl.txt_records ?? []),
  errors: [...h.errors, ...h.ssl.errors],
});

export const fromStored = (
  value: Prisma.JsonValue | null,
): CustomHostname | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as unknown as StoredVerification;
  return {
    id: '',
    hostname: '',
    status: 'pending',
    ssl: {
      status: 'pending_validation',
      txt_records: v.ssl_txt_records ?? [],
      errors: [],
    },
    ownership: v.ownership ?? null,
    errors: v.errors ?? [],
  };
};

/**
 * Reads custom hostnames at Cloudflare and stores what it says (docs/online-store/PLAN.md 4.3 step 3). It needs only the
 * database and the Cloudflare port, so the worker runs it without the rest of the API: `pollDue` is the background poller.
 */
@Injectable()
export class StoreDomainSyncService {
  private readonly logger = new Logger(StoreDomainSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOUDFLARE_HOSTNAMES)
    private readonly cloudflare: CloudflareHostnamesPort | null,
  ) {}

  get enabled() {
    return this.cloudflare !== null;
  }

  /** The worker polls the real API; the in-memory mock exists only inside the API process */
  get pollsInWorker() {
    return this.cloudflare !== null && this.cloudflare.name !== 'mock';
  }

  /**
   * Reads one custom hostname at Cloudflare and stores what it says. A failed call that may work later (timeout, rate limit)
   * only records the time, so the shop never sees a state we made up. Returns the new status.
   */
  async check(row: StoreDomain, now: Date): Promise<StoreDomain['status']> {
    if (!this.cloudflare || !row.cf_hostname_id) return row.status;
    let found: CustomHostname | null;
    try {
      found = await this.cloudflare.get(row.cf_hostname_id);
    } catch (error) {
      if (error instanceof CloudflareError && error.retryable) {
        await this.prisma.storeDomain.update({
          where: { id: row.id },
          data: { last_checked_at: now },
        });
        return row.status;
      }
      this.logger.warn(`Domain ${row.hostname}: ${(error as Error).message}`);
      return this.settle(row, now, null, {
        status: 'NEEDS_ATTENTION',
        reason:
          'We could not check this address. Please contact PosBuzz support.',
      });
    }
    let state: DomainState = found
      ? stateOf(found)
      : {
          status: 'NEEDS_ATTENTION',
          reason:
            'The connection could not be found any more. Remove the domain and add it again.',
        };
    if (
      state.status === 'WAITING_DNS' &&
      now.getTime() - row.created_at.getTime() > WAITING_GIVE_UP_MS
    ) {
      state = {
        status: 'NEEDS_ATTENTION',
        reason:
          'We could not find your DNS records after 7 days. Check that they are added exactly as shown, then remove the domain and add it again.',
      };
    }
    return this.settle(row, now, found, state);
  }

  private async settle(
    row: StoreDomain,
    now: Date,
    found: CustomHostname | null,
    state: DomainState,
  ): Promise<StoreDomain['status']> {
    await this.prisma.$transaction(async (tx) => {
      const live = state.status === 'LIVE';
      await tx.storeDomain.update({
        where: { id: row.id },
        data: {
          status: state.status,
          ssl_status: found?.ssl.status ?? row.ssl_status,
          verification: found
            ? (toStored(
                found,
                fromStored(row.verification),
              ) as unknown as Prisma.InputJsonValue)
            : undefined,
          failure_reason: state.reason,
          last_checked_at: now,
          went_live_at: live && !row.went_live_at ? now : undefined,
        },
      });
      if (state.status !== row.status) {
        await writeStoreAudit(tx, {
          consumerId: row.consumer_id,
          action: 'domain.status',
          entity: 'domain',
          entityId: row.id,
          diff: { hostname: row.hostname, from: row.status, to: state.status },
        });
      }
      if (live && row.status !== 'LIVE' && !row.suspended_at) {
        // PLAN 4.3 step 4: a domain that went Live becomes the main address, unless the shop already chose another custom one
        const other = await tx.storeDomain.findFirst({
          where: {
            consumer_id: row.consumer_id,
            is_primary: true,
            kind: 'CUSTOM',
            id: { not: row.id },
          },
          select: { id: true },
        });
        if (!other && !(await this.keepsFreeAddress(tx, row))) {
          await setPrimary(tx, row.consumer_id, row.id);
        }
      }
      if (!live && row.is_primary) await promoteSubdomain(tx, row.consumer_id);
    });
    return state.status;
  }

  /** A shop that is not entitled to custom domains any more keeps the free address as the main one */
  private async keepsFreeAddress(tx: Tx, row: StoreDomain): Promise<boolean> {
    const features = await loadEffectiveFeatures(tx, row.consumer_id);
    return !features.has(FEATURE_KEYS.onlineStoreCustomDomains);
  }

  /**
   * One round of the background poller (the worker runs it every minute): every custom domain that is due is read at
   * Cloudflare, newest and unfinished first. A domain that never went Live and has needed attention for two weeks is let go.
   */
  async pollDue(now: Date = new Date(), batch = 50) {
    const result = { checked: 0, live: 0, released: 0, failed: 0 };
    if (!this.cloudflare) return result;
    const rows = await this.prisma.storeDomain.findMany({
      where: {
        kind: 'CUSTOM',
        cf_hostname_id: { not: null },
        suspended_at: null,
      },
      orderBy: [{ last_checked_at: { sort: 'asc', nulls: 'first' } }],
      take: batch * 4,
    });
    for (const row of rows) {
      if (result.checked >= batch) break;
      const age = now.getTime() - row.created_at.getTime();
      const due =
        !row.last_checked_at ||
        now.getTime() - row.last_checked_at.getTime() >=
          recheckAfterMs(row.status, age);
      if (!due) continue;
      if (
        row.status === 'NEEDS_ATTENTION' &&
        !row.went_live_at &&
        age > CLAIM_EXPIRES_MS
      ) {
        try {
          await this.release(row);
          result.released += 1;
        } catch {
          result.failed += 1;
        }
        continue;
      }
      result.checked += 1;
      try {
        const status = await this.check(row, now);
        if (status === 'LIVE' && row.status !== 'LIVE') result.live += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.error(
          `Domain ${row.hostname}: ${(error as Error).message}`,
        );
      }
    }
    return result;
  }

  private async release(row: StoreDomain) {
    if (row.cf_hostname_id && this.cloudflare) {
      await this.cloudflare.remove(row.cf_hostname_id);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.storeDomain.delete({ where: { id: row.id } });
      await writeStoreAudit(tx, {
        consumerId: row.consumer_id,
        action: 'domain.expired',
        entity: 'domain',
        entityId: row.id,
        diff: { hostname: row.hostname },
      });
    });
  }
}

/** Makes one domain the shop's only primary host; the old one is cleared first because of the one-primary index */
export async function setPrimary(tx: Tx, consumerId: number, id: number) {
  await tx.storeDomain.updateMany({
    where: { consumer_id: consumerId, is_primary: true, id: { not: id } },
    data: { is_primary: false },
  });
  await tx.storeDomain.update({ where: { id }, data: { is_primary: true } });
}

/** The free address becomes the main one again (the shop's domain was removed, switched off or stopped working) */
export async function promoteSubdomain(tx: Tx, consumerId: number) {
  const free = await tx.storeDomain.findFirst({
    where: { consumer_id: consumerId, kind: 'SUBDOMAIN' },
    select: { id: true },
  });
  if (!free) return;
  await setPrimary(tx, consumerId, free.id);
}
