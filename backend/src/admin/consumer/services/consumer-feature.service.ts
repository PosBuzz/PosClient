import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { errorStack } from '../../../common/utils/error.util';
import { isClientError } from '../../../common/errors/client-error';
import {
  enforceEntitlements,
  isExpired,
  loadEffectiveFeatures,
} from '../../../common/features/entitlements';
import {
  featureDefinition,
  FEATURES,
} from '../../../common/features/feature-keys';
import {
  assertNoNewRoleViolations,
  shopRoleViolations,
} from '../../../common/features/permission-requirements';
import { FeatureService } from '../../../common/features/feature.service';
import { UpsertConsumerFeatureOverrideDto } from '../dto/consumer-feature-override.dto';

/** Super-admin side of per-shop feature overrides (trials, add-ons, support exceptions). */
@Injectable()
export class ConsumerFeatureService {
  private readonly logger = new Logger(ConsumerFeatureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly featureService: FeatureService,
  ) {}

  private async assertConsumer(consumerId: number) {
    const consumer = await this.prisma.consumer.findFirst({
      where: { id: consumerId, deleted_at: null },
      select: { id: true },
    });
    if (!consumer) throw new NotFoundException('Consumer not found');
  }

  /**
   * The shop's overrides (also expired ones, marked), the features it ends up with with where each comes from, and
   * its plan's own features, so the super-admin can compare plan and override side by side.
   */
  async list(consumerId: number) {
    try {
      await this.assertConsumer(consumerId);
      const now = new Date();
      const consumer = await this.prisma.consumer.findUniqueOrThrow({
        where: { id: consumerId },
        select: {
          plan: {
            select: {
              id: true,
              name: true,
              features: {
                select: { feature_key: true, limit_value: true },
                orderBy: { feature_key: 'asc' },
              },
            },
          },
        },
      });
      const overrides = await this.prisma.consumerFeatureOverride.findMany({
        where: { consumer_id: consumerId },
        include: { granted_by: { select: { id: true, name: true } } },
        orderBy: { feature_key: 'asc' },
      });
      const effective = await loadEffectiveFeatures(
        this.prisma,
        consumerId,
        now,
      );
      return {
        definitions: FEATURES,
        plan: {
          id: consumer.plan.id,
          name: consumer.plan.name,
          features: consumer.plan.features.map((row) => ({
            key: row.feature_key,
            limit: row.limit_value,
          })),
        },
        overrides: overrides.map((row) => ({
          ...row,
          expired: isExpired(row.expires_at, now),
        })),
        effective: [...effective.values()],
      };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Fetching feature overrides for consumer ${consumerId} failed`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch feature overrides',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Creates or replaces the override for one feature. Turning a feature on for a shop gives its Admin role the
   * permissions the feature unlocks; turning one off takes them from every role of the shop (one transaction).
   */
  async upsert(
    consumerId: number,
    key: string,
    dto: UpsertConsumerFeatureOverrideDto,
    grantedById?: number,
  ) {
    try {
      const definition = featureDefinition(key);
      if (!definition) {
        throw new BadRequestException(`Unknown feature "${key}".`);
      }
      const limit = dto.limit_value ?? null;
      if (limit !== null && !definition.limitLabel) {
        throw new BadRequestException(
          `${definition.label} does not take a limit.`,
        );
      }
      const expiresAt = dto.expires_at ?? null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        throw new BadRequestException('The expiry date must be in the future.');
      }
      await this.assertConsumer(consumerId);

      const data = {
        enabled: dto.enabled,
        limit_value: dto.enabled ? limit : null,
        expires_at: expiresAt,
        reason: dto.reason ?? null,
        granted_by_id: grantedById ?? null,
      };
      const row = await this.prisma.$transaction(async (tx) => {
        const before = await shopRoleViolations(tx, consumerId);
        const saved = await tx.consumerFeatureOverride.upsert({
          where: {
            consumer_id_feature_key: {
              consumer_id: consumerId,
              feature_key: key,
            },
          },
          update: data,
          create: { consumer_id: consumerId, feature_key: key, ...data },
        });
        await enforceEntitlements(tx, consumerId, { grantAdmin: true });
        await assertNoNewRoleViolations(before, tx, consumerId);
        return saved;
      });
      await this.featureService.invalidateConsumer(consumerId);
      return row;
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Saving feature override ${key} for consumer ${consumerId} failed`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to save feature override',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Removes the override: the shop falls back to what its plan says. Roles lose permissions it no longer has, and
   * the Admin role regains what the plan gives (after an override had switched a plan feature off).
   */
  async remove(consumerId: number, key: string) {
    try {
      await this.assertConsumer(consumerId);
      const existing = await this.prisma.consumerFeatureOverride.findUnique({
        where: {
          consumer_id_feature_key: {
            consumer_id: consumerId,
            feature_key: key,
          },
        },
        select: { id: true },
      });
      if (!existing) throw new NotFoundException('Override not found');

      await this.prisma.$transaction(async (tx) => {
        const before = await shopRoleViolations(tx, consumerId);
        await tx.consumerFeatureOverride.delete({ where: { id: existing.id } });
        // the shop is back on what its plan says: that may give the Admin role permissions again (an override that
        // had switched a plan feature off)
        await enforceEntitlements(tx, consumerId, { grantAdmin: true });
        await assertNoNewRoleViolations(before, tx, consumerId);
      });
      await this.featureService.invalidateConsumer(consumerId);
      return { success: true };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Removing feature override ${key} for consumer ${consumerId} failed`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to remove feature override',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
