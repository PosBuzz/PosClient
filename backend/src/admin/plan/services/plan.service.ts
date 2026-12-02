import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreatePlanDto } from '../dto/create-plan.dto';
import { UpdatePlanDto } from '../dto/update-plan.dto';
import { PlanFeatureDto } from '../dto/plan-feature.dto';
import { errorStack } from '../../../common/utils/error.util';
import { isClientError } from '../../../common/errors/client-error';
import {
  enforceEntitlements,
  healShopDefaultRoles,
  permissionFeatureKeys,
} from '../../../common/features/entitlements';
import {
  FEATURES,
  featureDefinition,
  featureLabel,
} from '../../../common/features/feature-keys';
import { requirementsFor } from '../../../common/features/permission-dependencies';
import {
  actionsOf,
  assertRequirementsMet,
} from '../../../common/features/permission-requirements';
import { FeatureService } from '../../../common/features/feature.service';

const planInclude = {
  permissions: { include: { permission: true } },
  features: { orderBy: { id: 'asc' } },
} satisfies Prisma.PlanInclude;

export interface PlanFeatureInput {
  key: string;
  limit: number | null;
}

@Injectable()
export class PlanService {
  private readonly logger = new Logger(PlanService.name);

  constructor(
    private prisma: PrismaService,
    private featureService: FeatureService,
  ) {}

  /** The features a plan can include, for the plan editor. */
  listFeatureDefinitions() {
    return FEATURES;
  }

  /** Checks the submitted features: known keys, listed once, a limit only where the feature takes one. */
  private normalizeFeatures(features: PlanFeatureDto[]): PlanFeatureInput[] {
    const seen = new Set<string>();
    return features.map((feature) => {
      const definition = featureDefinition(feature.key);
      if (!definition) {
        throw new BadRequestException(`Unknown feature "${feature.key}".`);
      }
      if (seen.has(feature.key)) {
        throw new BadRequestException(
          `The feature "${feature.key}" is listed twice.`,
        );
      }
      seen.add(feature.key);
      const limit = feature.limit ?? null;
      if (limit !== null && !definition.limitLabel) {
        throw new BadRequestException(
          `${definition.label} does not take a limit.`,
        );
      }
      return { key: feature.key, limit };
    });
  }

  /** A permission that needs a feature can only be in a plan that includes that feature. */
  private async assertPermissionsHaveFeatures(
    db: Prisma.TransactionClient | PrismaService,
    permissionIds: number[],
    featureKeys: string[],
  ) {
    if (!permissionIds.length) return;
    const gated = await db.permission.findMany({
      where: { id: { in: permissionIds }, feature_key: { not: null } },
      select: {
        label: true,
        action: true,
        feature_key: true,
        alt_feature_keys: true,
      },
    });
    for (const permission of gated) {
      // Any one of the permission's features is enough (messaging: SMS or email)
      const needs = permissionFeatureKeys(permission);
      if (needs.length && !needs.some((key) => featureKeys.includes(key))) {
        const names = needs.map((key) => `"${featureLabel(key)}"`);
        const needed =
          needs.length === 1
            ? `the feature ${names[0]}`
            : `one of the features ${names.join(' or ')}`;
        throw new BadRequestException(
          `The permission "${permission.label ?? permission.action}" needs ${needed}, which this plan does not include.`,
        );
      }
    }
    // What a permission needs besides its own feature: other permissions and further plan features (D-130)
    assertRequirementsMet(
      await actionsOf(db, permissionIds),
      featureKeys,
      'plan',
    );
  }

  async create(data: CreatePlanDto) {
    try {
      const features = this.normalizeFeatures(data.features ?? []);
      await this.assertPermissionsHaveFeatures(
        this.prisma,
        data.permission_ids,
        features.map((f) => f.key),
      );

      const result = await this.prisma.plan.create({
        data: {
          name: data.name,
          price: data.price,
          max_products: data.max_products ?? null,
          permissions: {
            create: data.permission_ids.map((permission_id) => ({
              permission: { connect: { id: permission_id } },
            })),
          },
          ...(features.length && {
            features: {
              create: features.map((f) => ({
                feature_key: f.key,
                limit_value: f.limit,
              })),
            },
          }),
        },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error('Plan creation failed', errorStack(error));

      throw new HttpException(
        'Failed to create plan',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findAll() {
    try {
      return await this.prisma.plan.findMany({
        include: planInclude,
        orderBy: { id: 'asc' },
      });
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error('Fetching plans failed', errorStack(error));

      throw new HttpException(
        'Failed to fetch plans',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findOne(id: number) {
    try {
      const plan = await this.prisma.plan.findUnique({
        where: { id },
        include: planInclude,
      });

      if (!plan) {
        throw new HttpException('Plan not found', HttpStatus.NOT_FOUND);
      }

      return plan;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Fetching plan ${id} failed`, errorStack(error));

      throw new HttpException(
        'Failed to fetch plan',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async update(planId: number, data: UpdatePlanDto) {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const { permission_ids, features, ...rest } = data;
        const wanted =
          features === undefined ? undefined : this.normalizeFeatures(features);

        // The plan's permissions and features must agree: a permission that needs a feature is only allowed
        // in a plan that includes it. Whichever side was not sent is read from the plan as it is now.
        if (permission_ids !== undefined || wanted !== undefined) {
          const permissionIds =
            permission_ids ??
            (
              await tx.planPermission.findMany({
                where: { plan_id: planId },
                select: { permission_id: true },
              })
            ).map((p) => p.permission_id);
          const featureKeys =
            wanted?.map((f) => f.key) ??
            (
              await tx.planFeature.findMany({
                where: { plan_id: planId },
                select: { feature_key: true },
              })
            ).map((f) => f.feature_key);
          await this.assertPermissionsHaveFeatures(
            tx,
            permissionIds,
            featureKeys,
          );
        }

        const updated = await this.updatePlanRow(
          tx,
          planId,
          rest,
          permission_ids,
        );

        if (permission_ids !== undefined && wanted === undefined) {
          // The plan may have gained a permission a default store role template wants (D-131)
          const consumers = await tx.consumer.findMany({
            where: { plan_id: planId },
            select: { id: true },
          });
          for (const consumer of consumers) {
            await healShopDefaultRoles(tx, consumer.id);
          }
        }

        if (wanted !== undefined) {
          await tx.planFeature.deleteMany({
            where: {
              plan_id: planId,
              feature_key: { notIn: wanted.map((f) => f.key) },
            },
          });
          for (const feature of wanted) {
            await tx.planFeature.upsert({
              where: {
                plan_id_feature_key: {
                  plan_id: planId,
                  feature_key: feature.key,
                },
              },
              update: { limit_value: feature.limit },
              create: {
                plan_id: planId,
                feature_key: feature.key,
                limit_value: feature.limit,
              },
            });
          }

          // A feature that left the plan takes its permissions from every role of every shop on the plan (as a
          // plan change does); a feature that arrived gives the shops' Admin roles the permissions it unlocks.
          const consumers = await tx.consumer.findMany({
            where: { plan_id: planId },
            select: { id: true },
          });
          for (const consumer of consumers) {
            await enforceEntitlements(tx, consumer.id, { grantAdmin: true });
          }
        }
        return updated;
      });
      if (data.features !== undefined || data.permission_ids !== undefined) {
        await this.featureService.invalidateAll();
      }
      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Updating plan ${planId} failed`, errorStack(error));

      throw new HttpException(
        'Failed to update plan',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** The plan row and its permission list (the pre-existing update logic, unchanged). */
  private async updatePlanRow(
    tx: Prisma.TransactionClient,
    planId: number,
    rest: Omit<UpdatePlanDto, 'permission_ids' | 'features'>,
    permission_ids: number[] | undefined,
  ) {
    // An empty list is a real request (remove every permission), not "no change"
    if (permission_ids) {
      // Current permissions
      const currentPlanPermissions = await tx.planPermission.findMany({
        where: { plan_id: planId },
        select: { permission_id: true },
      });

      const currentPermissionIds = currentPlanPermissions.map(
        (p) => p.permission_id,
      );

      const addedPermissions = permission_ids.filter(
        (id) => !currentPermissionIds.includes(id),
      );

      const removedPermissions = currentPermissionIds.filter(
        (id) => !permission_ids.includes(id),
      );

      // Remove existing permissions
      await tx.planPermission.deleteMany({
        where: { plan_id: planId },
      });

      // Handle removed permissions
      if (removedPermissions.length > 0) {
        const consumersWithPlan = await tx.consumer.findMany({
          where: { plan_id: planId },
          select: { id: true },
        });

        const consumerIds = consumersWithPlan.map((c) => c.id);

        if (consumerIds.length > 0) {
          await tx.rolePermission.deleteMany({
            where: {
              permission_id: { in: removedPermissions },
              role: {
                consumer_id: { in: consumerIds },
              },
            },
          });
        }
      }

      // Handle added permissions
      if (addedPermissions.length > 0) {
        const consumersWithPlan = await tx.consumer.findMany({
          where: { plan_id: planId },
          include: {
            roles: {
              where: {
                name: 'Admin',
                is_admin: true,
              },
              select: { id: true },
            },
          },
        });

        for (const consumer of consumersWithPlan) {
          if (consumer.roles.length > 0) {
            const adminRoleId = consumer.roles[0].id;

            for (const permissionId of addedPermissions) {
              const existingPermission = await tx.rolePermission.findFirst({
                where: {
                  role_id: adminRoleId,
                  permission_id: permissionId,
                },
              });

              if (!existingPermission) {
                await tx.rolePermission.create({
                  data: {
                    role_id: adminRoleId,
                    permission_id: permissionId,
                  },
                });
              }
            }
          }
        }
      }

      // Update plan
      return tx.plan.update({
        where: { id: planId },
        data: {
          ...rest,
          permissions: {
            create: permission_ids.map((permission_id) => ({
              permission: { connect: { id: permission_id } },
            })),
          },
        },
      });
    }

    // Update only basic info
    return tx.plan.update({
      where: { id: planId },
      data: { ...rest },
    });
  }

  /** Permission catalogue used to populate the plan form. */
  async findAllPermissions() {
    try {
      const rows = await this.prisma.permission.findMany({
        orderBy: { id: 'asc' },
      });
      // what each permission needs and why (D-130), for the plan maker
      return rows.map((row) => ({
        ...row,
        requires: requirementsFor(row.action),
      }));
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error('Fetching permissions failed', errorStack(error));

      throw new HttpException(
        'Failed to fetch permissions',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async remove(id: number) {
    try {
      await this.prisma.plan.delete({ where: { id } });

      return { success: true };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Deleting plan ${id} failed`, errorStack(error));

      // A missing plan (P2025) and subscribed consumers (P2003, onDelete: Restrict) are Prisma
      // client errors, which isClientError above already passes to the Prisma filter.
      throw new HttpException(
        'Failed to delete plan',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
