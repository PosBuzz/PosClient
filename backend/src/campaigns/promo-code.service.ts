import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { generateCode, isValidCode, normalizeCode } from './promo-code';
import {
  RedeemInput,
  redeemPromoCode,
  releasePromoCode,
  usablePromoCode,
  withPromotion,
} from './promo-code-redeem';

type Db = Prisma.TransactionClient | PrismaService;

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

/** Promo codes (PLAN 23.4 and 25 P5): a code points at a promotion; it decides who may use it, how often and until when */
@Injectable()
export class PromoCodeService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    consumerId: number,
    query: {
      q?: string;
      promotion_id?: number;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const where: Prisma.PromoCodeWhereInput = {
      consumer_id: consumerId,
      // Codes made one per recipient by a campaign are many; the list shows the codes the shop made itself unless asked
      ...(query.promotion_id !== undefined && {
        promotion_id: query.promotion_id,
      }),
      ...(query.q && { code: { contains: query.q.trim().toUpperCase() } }),
    };
    const [total, items] = await Promise.all([
      this.prisma.promoCode.count({ where }),
      this.prisma.promoCode.findMany({
        where,
        include: withPromotion,
        orderBy: { id: 'desc' },
        take: Math.min(query.limit ?? 50, 200),
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items };
  }

  /** A code the shop makes by hand: shared by customers, optionally limited in number and in time */
  async create(
    consumerId: number,
    userId: number | null,
    input: {
      code: string;
      promotion_id: number;
      max_redemptions?: number | null;
      expires_at?: Date | null;
    },
  ) {
    const code = normalizeCode(input.code);
    if (!isValidCode(code)) {
      throw new BadRequestException(
        'A code is 3 to 32 letters, digits, dashes or underscores, for example EID20.',
      );
    }
    await this.requirePromotion(consumerId, input.promotion_id);
    if (
      input.max_redemptions !== undefined &&
      input.max_redemptions !== null &&
      (!Number.isInteger(input.max_redemptions) || input.max_redemptions < 1)
    ) {
      throw new BadRequestException('The most uses must be 1 or more.');
    }
    try {
      return await this.prisma.promoCode.create({
        data: {
          consumer_id: consumerId,
          promotion_id: input.promotion_id,
          code,
          kind: 'SHARED',
          max_redemptions: input.max_redemptions ?? null,
          expires_at: input.expires_at ?? null,
          created_by_user_id: userId,
        },
        include: withPromotion,
      });
    } catch (error) {
      if (isUnique(error)) {
        throw new ConflictException('That code already exists.');
      }
      throw error;
    }
  }

  async update(
    consumerId: number,
    id: number,
    change: {
      active?: boolean;
      max_redemptions?: number | null;
      expires_at?: Date | null;
    },
  ) {
    const row = await this.find(consumerId, id);
    if (
      change.max_redemptions !== undefined &&
      change.max_redemptions !== null &&
      (!Number.isInteger(change.max_redemptions) ||
        change.max_redemptions < Math.max(1, row.redeemed_count))
    ) {
      throw new BadRequestException(
        'The most uses cannot be less than the times it was already used.',
      );
    }
    if (row.kind === 'UNIQUE' && change.max_redemptions !== undefined) {
      throw new BadRequestException('A single-use code always has one use.');
    }
    return this.prisma.promoCode.update({
      where: { id },
      data: {
        ...(change.active !== undefined && { active: change.active }),
        ...(change.max_redemptions !== undefined && {
          max_redemptions: change.max_redemptions,
        }),
        ...(change.expires_at !== undefined && {
          expires_at: change.expires_at,
        }),
      },
      include: withPromotion,
    });
  }

  /** A code that was used stays on record (it explains old sales): switch it off instead */
  async remove(consumerId: number, id: number): Promise<void> {
    const row = await this.find(consumerId, id);
    if (row.redeemed_count > 0) {
      throw new ConflictException(
        'This code was already used. Switch it off instead of deleting it.',
      );
    }
    await this.prisma.promoCode.delete({ where: { id } });
  }

  async find(consumerId: number, id: number) {
    const row = await this.prisma.promoCode.findFirst({
      where: { id, consumer_id: consumerId },
      include: withPromotion,
    });
    if (!row) throw new NotFoundException('Code not found.');
    return row;
  }

  /**
   * Checks a code a customer gives at the counter or on the website, and says which promotion it unlocks. The caller applies
   * the promotion itself (the POS sends `applied_promotion_id`), and the sale then redeems the code.
   */
  async lookup(
    consumerId: number,
    rawCode: string,
    buyer: { customerId?: number | null; phone?: string | null } = {},
    now: Date = new Date(),
  ) {
    const code = await usablePromoCode(
      this.prisma,
      consumerId,
      rawCode,
      buyer,
      now,
    );
    return {
      code: code.code,
      kind: code.kind,
      promotion: {
        id: code.promotion.id,
        name: code.promotion.name,
        discount_type: code.promotion.discount_type,
        discount_value: Number(code.promotion.discount_value),
      },
    };
  }

  /**
   * Makes one single-use code for one recipient of a campaign or automation. Retries when a random code collides.
   * Safe to call inside the caller's transaction.
   */
  async issueUnique(
    db: Db,
    input: {
      consumerId: number;
      promotionId: number;
      campaignId?: number;
      automationId?: number;
      customerId: number | null;
      phone: string;
      prefix?: string;
      expiresAt?: Date | null;
    },
  ) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return await db.promoCode.create({
          data: {
            consumer_id: input.consumerId,
            promotion_id: input.promotionId,
            code: generateCode(input.prefix ?? '', 8),
            kind: 'UNIQUE',
            max_redemptions: 1,
            expires_at: input.expiresAt ?? null,
            campaign_id: input.campaignId ?? null,
            automation_id: input.automationId ?? null,
            customer_id: input.customerId,
            phone: input.phone,
          },
        });
      } catch (error) {
        if (!isUnique(error)) throw error;
      }
    }
    throw new ConflictException('Could not make a unique code. Try again.');
  }

  /** Uses a code on a sale, in the sale's own transaction (see `redeemPromoCode`) */
  redeem(
    tx: Prisma.TransactionClient,
    input: RedeemInput,
    now: Date = new Date(),
  ) {
    return redeemPromoCode(tx, input, now);
  }

  /** Gives a use back when the sale that took it is deleted */
  release(tx: Prisma.TransactionClient, saleId: number): Promise<void> {
    return releasePromoCode(tx, saleId);
  }

  private async requirePromotion(consumerId: number, id: number) {
    const promotion = await this.prisma.promotion.findFirst({
      where: { id, consumer_id: consumerId },
      select: { id: true },
    });
    if (!promotion) throw new NotFoundException('Promotion not found.');
  }
}
