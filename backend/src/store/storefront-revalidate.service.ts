import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { signStoreHost } from './store-host';

const TIMEOUT_MS = 3000;

/**
 * Tells the storefront to forget what it cached for a shop's addresses (PLAN 10 "Caching and publishing"), so a publish or
 * a domain change shows at once instead of after the short cache lifetime. Best effort: without `STOREFRONT_INTERNAL_URL`
 * nothing is sent, and a storefront that does not answer never fails the shop's change. The call is signed like every call
 * between the two (D-088), for the one host it clears.
 */
@Injectable()
export class StorefrontRevalidateService {
  private readonly logger = new Logger(StorefrontRevalidateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** `alsoHosts` are addresses the shop no longer has (a removed domain) */
  async trigger(consumerId: number, alsoHosts: string[] = []): Promise<void> {
    const base = this.config.storefrontInternalUrl;
    const secret = this.config.storeInternalSecret;
    if (!base || !secret) return;
    try {
      const rows = await this.prisma.storeDomain.findMany({
        where: { consumer_id: consumerId },
        select: { hostname: true },
      });
      const hosts = new Set([...rows.map((r) => r.hostname), ...alsoHosts]);
      await Promise.all(
        [...hosts].map((host) => this.send(base, secret, host)),
      );
    } catch (error) {
      this.logger.warn(
        `Storefront cache not cleared: ${(error as Error).message}`,
      );
    }
  }

  private async send(base: string, secret: string, host: string) {
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await fetch(`${base}/api/revalidate`, {
      method: 'POST',
      headers: {
        'x-store-host': host,
        'x-store-timestamp': String(timestamp),
        'x-store-signature': signStoreHost(host, timestamp, secret),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`the storefront answered ${response.status}`);
    }
  }
}
