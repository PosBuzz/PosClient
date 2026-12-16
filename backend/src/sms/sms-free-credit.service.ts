import { Injectable, Logger } from '@nestjs/common';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { loadEffectiveFeatures } from '../common/features/entitlements';
import { errorMessage } from '../common/utils/error.util';
import { PrismaService } from '../prisma/prisma.service';
import { SmsCreditService } from './sms-credit.service';
import { SmsPricingService } from './sms-pricing.service';

/** The calendar month in Dhaka as `YYYY-MM`; the key of a month's free credit */
export function dhakaMonth(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(at);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}`;
}

/**
 * Monthly free credit (PLAN section 22.2, plan feature `messaging.monthly_free_credit`). The feature's limit is the number
 * of free SMS a month; the shop is credited that many segments at its non-masked promotional price (the cheapest route, so
 * the free credit is never worth more than the plan says). A month is granted once per shop: the ledger key
 * `free:<shop>:<yyyy-mm>` makes a repeat run (or a second worker) harmless.
 */
@Injectable()
export class SmsFreeCreditService {
  private readonly logger = new Logger(SmsFreeCreditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly credit: SmsCreditService,
    private readonly pricing: SmsPricingService,
  ) {}

  /** Grants one shop its credit for `month`. Returns the poisha granted (0 when the plan has none or it was already granted). */
  async grantForShop(consumerId: number, month: string): Promise<number> {
    const features = await loadEffectiveFeatures(this.prisma, consumerId);
    const feature = features.get(FEATURE_KEYS.messagingMonthlyFreeCredit);
    if (!feature || !feature.limit || feature.limit < 1) return 0;
    if (!features.has(FEATURE_KEYS.messagingSms)) return 0;
    const price = await this.pricing.priceFor(
      consumerId,
      'NONMASKED_PROMOTIONAL',
    );
    const amount = feature.limit * price.unitPoisha;
    if (amount < 1) return 0;
    const { replayed } = await this.credit.credit({
      consumerId,
      amountPoisha: amount,
      kind: 'FREE_MONTHLY',
      note: `Free monthly credit for ${month}: ${feature.limit} SMS`,
      idempotencyKey: `free:${consumerId}:${month}`,
    });
    return replayed ? 0 : amount;
  }

  /** Grants every shop its credit for `month`; one shop failing does not stop the others */
  async grantForAllShops(
    month: string,
  ): Promise<{ granted: number; failed: number }> {
    const shops = await this.prisma.consumer.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    let granted = 0;
    let failed = 0;
    for (const shop of shops) {
      try {
        if ((await this.grantForShop(shop.id, month)) > 0) granted += 1;
      } catch (error) {
        failed += 1;
        this.logger.error(
          `Free credit for shop ${shop.id} failed: ${errorMessage(error)}`,
        );
      }
    }
    return { granted, failed };
  }
}
