import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { loadEffectiveFeatures } from '../common/features/entitlements';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import {
  CODE_PROBLEM_MESSAGE,
  CodeFacts,
  codeProblem,
  normalizeCode,
} from './promo-code';

type Db = Prisma.TransactionClient | PrismaClient;

export const withPromotion = {
  promotion: {
    select: {
      id: true,
      name: true,
      discount_type: true,
      discount_value: true,
      is_active: true,
      start_date: true,
      end_date: true,
    },
  },
} satisfies Prisma.PromoCodeInclude;

export type CodeWithPromotion = Prisma.PromoCodeGetPayload<{
  include: typeof withPromotion;
}>;

const facts = (code: CodeWithPromotion): CodeFacts => ({
  active: code.active,
  expires_at: code.expires_at,
  max_redemptions: code.max_redemptions,
  redeemed_count: code.redeemed_count,
  customer_id: code.customer_id,
  phone: code.phone,
  promotion_active: code.promotion.is_active,
  promotion_starts_at: code.promotion.start_date,
  promotion_ends_at: code.promotion.end_date,
});

/**
 * The code a customer typed, if it can be used right now by this buyer; otherwise a readable 400. These are plain functions
 * over a Prisma client so the sale can redeem a code inside its own transaction (like `enforceEntitlements`).
 */
export async function usablePromoCode(
  db: Db,
  consumerId: number,
  rawCode: string,
  buyer: { customerId?: number | null; phone?: string | null },
  now: Date,
): Promise<CodeWithPromotion> {
  const features = await loadEffectiveFeatures(db, consumerId, now);
  if (!features.has(FEATURE_KEYS.campaigns)) {
    throw new BadRequestException(CODE_PROBLEM_MESSAGE.not_found);
  }
  const row = await db.promoCode.findUnique({
    where: {
      consumer_id_code: {
        consumer_id: consumerId,
        code: normalizeCode(rawCode),
      },
    },
    include: withPromotion,
  });
  if (!row) throw new BadRequestException(CODE_PROBLEM_MESSAGE.not_found);
  const problem = codeProblem(facts(row), now, buyer);
  if (problem) throw new BadRequestException(CODE_PROBLEM_MESSAGE[problem]);
  return row;
}

export interface RedeemInput {
  consumerId: number;
  code: string;
  saleId: number;
  promotionId: number | null;
  customerId: number | null;
  phone: string | null;
  discount: number;
}

/**
 * Uses a code on a sale, in the sale's own transaction: the use is counted with a conditional update, so two sales racing
 * for the last use of a code cannot both win.
 */
export async function redeemPromoCode(
  tx: Prisma.TransactionClient,
  input: RedeemInput,
  now: Date = new Date(),
): Promise<number> {
  const row = await usablePromoCode(
    tx,
    input.consumerId,
    input.code,
    { customerId: input.customerId, phone: input.phone },
    now,
  );
  if (input.promotionId !== row.promotion_id) {
    throw new BadRequestException(
      'This code is for a different offer than the one on the sale.',
    );
  }
  const claimed = await tx.promoCode.updateMany({
    where: {
      id: row.id,
      active: true,
      ...(row.max_redemptions !== null && {
        redeemed_count: { lt: row.max_redemptions },
      }),
    },
    data: { redeemed_count: { increment: 1 } },
  });
  if (!claimed.count) {
    throw new BadRequestException(CODE_PROBLEM_MESSAGE.used_up);
  }
  await tx.promoCodeRedemption.create({
    data: {
      consumer_id: input.consumerId,
      promo_code_id: row.id,
      sale_id: input.saleId,
      customer_id: input.customerId,
      discount: input.discount,
    },
  });
  return row.id;
}

/** Gives a use back when the sale that took it is deleted */
export async function releasePromoCode(
  tx: Prisma.TransactionClient,
  saleId: number,
): Promise<void> {
  const redemption = await tx.promoCodeRedemption.findUnique({
    where: { sale_id: saleId },
  });
  if (!redemption) return;
  await tx.promoCodeRedemption.delete({ where: { id: redemption.id } });
  await tx.promoCode.updateMany({
    where: { id: redemption.promo_code_id, redeemed_count: { gt: 0 } },
    data: { redeemed_count: { decrement: 1 } },
  });
}
