import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CreateRewardsPointTransactionDto,
  RewardsTransactionType,
} from './dto/rewards-transaction.dto';

type Tx = Prisma.TransactionClient;

/**
 * Writes one points movement and the customer's new balance inside the caller's transaction. The balance row is
 * locked first, so two movements of one customer can never both start from the same balance.
 */
export async function writePointTransaction(
  tx: Tx,
  dto: CreateRewardsPointTransactionDto,
  consumerId: number,
  expiryDate?: Date | null,
  userId?: number,
) {
  // The customer id comes from the caller: it must belong to this tenant,
  // or one shop could change another shop's customer balances
  const owner = await tx.customer.findFirst({
    where: { id: dto.customer_id, consumer_id: consumerId },
    select: { id: true },
  });
  if (!owner) {
    throw new NotFoundException('Customer not found');
  }

  // Ensure the balance row exists, then lock it: concurrent redemptions
  // must not both read the same balance and both spend it
  await tx.customerRewardsPoints.upsert({
    where: { customer_id: dto.customer_id },
    update: {},
    create: {
      customer_id: dto.customer_id,
      consumer_id: consumerId,
      total_points: 0,
      lifetime_earned: 0,
      lifetime_redeemed: 0,
    },
  });
  await tx.$queryRaw`
      SELECT "id" FROM "customer_rewards_points"
      WHERE "customer_id" = ${dto.customer_id}
      FOR UPDATE`;
  const customerPoints = await tx.customerRewardsPoints.findUniqueOrThrow({
    where: { customer_id: dto.customer_id },
  });

  const balanceBefore = customerPoints.total_points;
  const balanceAfter = balanceBefore + dto.points;

  if (balanceAfter < 0) {
    throw new BadRequestException('Insufficient points balance');
  }

  // Create transaction record
  const transaction = await tx.rewardsPointTransaction.create({
    data: {
      customer_id: dto.customer_id,
      consumer_id: consumerId,
      type: dto.type,
      points: dto.points,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      sale_id: dto.sale_id,
      description: dto.description,
      reference: dto.reference,
      expiry_date: expiryDate,
      created_by_user_id: userId,
      notes: dto.notes,
    },
  });

  // Update customer points
  const updateData: any = {
    total_points: balanceAfter,
  };

  if (dto.type === RewardsTransactionType.EARN) {
    updateData.lifetime_earned = customerPoints.lifetime_earned + dto.points;
    updateData.last_earned_at = new Date();
  } else if (dto.type === RewardsTransactionType.REDEEM) {
    updateData.lifetime_redeemed =
      customerPoints.lifetime_redeemed + Math.abs(dto.points);
    updateData.last_redeemed_at = new Date();
  }

  await tx.customerRewardsPoints.update({
    where: { customer_id: dto.customer_id },
    data: updateData,
  });

  return transaction;
}

/** The rewards rules of a shop that never saved any */
export const DEFAULT_REWARDS_SETTINGS = {
  is_enabled: true,
  points_per_currency: 1,
  minimum_purchase_amount: 0,
  maximum_points_per_sale: null,
  redemption_value: 0.01,
  minimum_redemption: 100,
  maximum_redemption: null,
  points_expire_days: null,
  allow_partial_redemption: true,
  earn_on_sale_only: true,
};

type EarnRules = {
  minimum_purchase_amount: Prisma.Decimal | number | string;
  points_per_currency: Prisma.Decimal | number | string;
  maximum_points_per_sale: Prisma.Decimal | number | string | null;
  points_expire_days: number | null;
};

/** Whole points a purchase of this amount earns: 0 under the minimum, capped at the per-sale maximum */
export function pointsForPurchase(rules: EarnRules, amount: number): number {
  if (amount < Number(rules.minimum_purchase_amount)) return 0;
  let points = Math.floor(amount * Number(rules.points_per_currency));
  if (
    rules.maximum_points_per_sale &&
    points > Number(rules.maximum_points_per_sale)
  ) {
    points = Number(rules.maximum_points_per_sale);
  }
  return Math.max(0, points);
}

export function pointsExpiry(rules: EarnRules): Date | null {
  return rules.points_expire_days
    ? new Date(Date.now() + rules.points_expire_days * 24 * 60 * 60 * 1000)
    : null;
}
