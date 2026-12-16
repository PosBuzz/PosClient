import { BadRequestException, Injectable } from '@nestjs/common';
import { SmsPriceOverride, SmsRoute } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SMS_ROUTES } from './sms-routes';
import { countSegments, SegmentCount } from './sms-segments';

export interface RoutePrice {
  route: SmsRoute;
  pricePoisha: number;
  platformFeePoisha: number;
  /** What a shop pays per segment: price + platform fee */
  unitPoisha: number;
  /** True when this shop has its own price for the route */
  overridden: boolean;
}

export interface SmsQuote extends SegmentCount {
  route: SmsRoute;
  unitPoisha: number;
  totalPoisha: number;
}

const MAX_PRICE_POISHA = 100_000;

function assertPrice(label: string, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_PRICE_POISHA) {
    throw new BadRequestException(
      `${label} must be a whole number of poisha from 0 to ${MAX_PRICE_POISHA}.`,
    );
  }
}

/**
 * The super-admin price table (PLAN section 22.2): one price per segment per route, a platform fee shown separately, and
 * an optional price for one shop that replaces the table price. Prices are whole poisha.
 */
@Injectable()
export class SmsPricingService {
  constructor(private readonly prisma: PrismaService) {}

  /** The price of every route for a shop (its overrides applied), or the plain table when no shop is given */
  async priceTable(consumerId?: number): Promise<RoutePrice[]> {
    const [table, overrides] = await Promise.all([
      this.prisma.smsPrice.findMany(),
      consumerId === undefined
        ? Promise.resolve([] as SmsPriceOverride[])
        : this.prisma.smsPriceOverride.findMany({
            where: { consumer_id: consumerId },
          }),
    ]);
    return SMS_ROUTES.map((route) => {
      const override = overrides.find((entry) => entry.route === route);
      const row = override ?? table.find((entry) => entry.route === route);
      if (!row) {
        throw new BadRequestException(`No SMS price is set for ${route}.`);
      }
      return {
        route,
        pricePoisha: row.price_poisha,
        platformFeePoisha: row.platform_fee_poisha,
        unitPoisha: row.price_poisha + row.platform_fee_poisha,
        overridden: Boolean(override),
      };
    });
  }

  async priceFor(consumerId: number, route: SmsRoute): Promise<RoutePrice> {
    const prices = await this.priceTable(consumerId);
    return prices.find((price) => price.route === route) as RoutePrice;
  }

  /** Segment count and cost of a text on a route, for the cost preview and for reserving credit */
  async quote(
    consumerId: number,
    route: SmsRoute,
    text: string,
  ): Promise<SmsQuote> {
    const price = await this.priceFor(consumerId, route);
    const counted = countSegments(text);
    return {
      ...counted,
      route,
      unitPoisha: price.unitPoisha,
      totalPoisha: price.unitPoisha * counted.segments,
    };
  }

  async setPrice(
    route: SmsRoute,
    pricePoisha: number,
    platformFeePoisha: number,
    adminId: number,
  ): Promise<RoutePrice> {
    assertPrice('The price', pricePoisha);
    assertPrice('The platform fee', platformFeePoisha);
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.smsPrice.findUnique({ where: { route } });
      await tx.smsPrice.upsert({
        where: { route },
        update: {
          price_poisha: pricePoisha,
          platform_fee_poisha: platformFeePoisha,
          updated_by_admin_id: adminId,
        },
        create: {
          route,
          price_poisha: pricePoisha,
          platform_fee_poisha: platformFeePoisha,
          updated_by_admin_id: adminId,
        },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'price.set',
          details: {
            route,
            from: before && {
              price_poisha: before.price_poisha,
              platform_fee_poisha: before.platform_fee_poisha,
            },
            to: {
              price_poisha: pricePoisha,
              platform_fee_poisha: platformFeePoisha,
            },
          },
        },
      });
    });
    return (await this.priceTable()).find(
      (price) => price.route === route,
    ) as RoutePrice;
  }

  async setOverride(
    consumerId: number,
    route: SmsRoute,
    pricePoisha: number,
    platformFeePoisha: number,
    adminId: number,
  ): Promise<RoutePrice> {
    assertPrice('The price', pricePoisha);
    assertPrice('The platform fee', platformFeePoisha);
    await this.prisma.$transaction(async (tx) => {
      await tx.smsPriceOverride.upsert({
        where: { consumer_id_route: { consumer_id: consumerId, route } },
        update: {
          price_poisha: pricePoisha,
          platform_fee_poisha: platformFeePoisha,
          updated_by_admin_id: adminId,
        },
        create: {
          consumer_id: consumerId,
          route,
          price_poisha: pricePoisha,
          platform_fee_poisha: platformFeePoisha,
          updated_by_admin_id: adminId,
        },
      });
      await tx.smsAdminAudit.create({
        data: {
          actor_admin_id: adminId,
          action: 'price.override.set',
          consumer_id: consumerId,
          details: {
            route,
            price_poisha: pricePoisha,
            platform_fee_poisha: platformFeePoisha,
          },
        },
      });
    });
    return this.priceFor(consumerId, route);
  }

  async clearOverride(
    consumerId: number,
    route: SmsRoute,
    adminId: number,
  ): Promise<RoutePrice> {
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.smsPriceOverride.deleteMany({
        where: { consumer_id: consumerId, route },
      });
      if (removed.count) {
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: adminId,
            action: 'price.override.clear',
            consumer_id: consumerId,
            details: { route },
          },
        });
      }
    });
    return this.priceFor(consumerId, route);
  }
}
