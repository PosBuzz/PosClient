// consumer.service.ts

import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as bcryptjs from 'bcryptjs';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateConsumerDto } from '../dto/create-consumer.dto';
import { UpdateConsumerDto } from '../dto/update-consumer.dto';
import { ReceiptPdfSettingService } from 'src/consumer/receipt-pdf/services/receipt-pdf-setting.service';
import { errorStack } from '../../../common/utils/error.util';
import { isClientError } from '../../../common/errors/client-error';
import { FeatureService } from '../../../common/features/feature.service';
import { enforceEntitlements } from '../../../common/features/entitlements';
import { assertSubdomainNotReserved } from '../../../common/reserved-subdomains';

@Injectable()
export class ConsumerService {
  private readonly logger = new Logger(ConsumerService.name);

  constructor(
    private prisma: PrismaService,
    private receiptPdfSettingService: ReceiptPdfSettingService,
    private featureService: FeatureService,
  ) {}

  async create(data: CreateConsumerDto) {
    // A reserved name (api, www, ...) never resolves to a shop, so it is refused here instead of creating a shop nobody can reach
    assertSubdomainNotReserved(data.subdomain);
    try {
      const { password, email, name, ...consumerData } = data;

      return await this.prisma.$transaction(async (tx) => {
        // Step 1: Create the consumer
        const consumer = await tx.consumer.create({
          data: {
            ...consumerData,
            email,
          },
        });

        // Step 2: Create the Admin role
        const role = await tx.role.create({
          data: {
            name: 'Admin',
            is_admin: true,
            consumer_id: consumer.id,
          },
        });

        // Step 3: Create the user
        const user = await tx.user.create({
          data: {
            email,
            name,
            password: bcryptjs.hashSync(password, 10),
            consumer_id: consumer.id,
            role_id: role.id,
            // Admin accounts start with two-step login on (PLAN 21.2); it is enforced once the email is confirmed
            two_factor_enabled: true,
          },
        });

        // Step 4: Give the admin role every permission the shop is entitled to (its plan's permissions whose
        // feature the plan or an override includes)
        const { allowedPermissionIds } = await enforceEntitlements(
          tx,
          consumer.id,
          { grantAdmin: true },
        );

        // Step 4b: Create the default "Cash In Charge" role — the shop-floor
        // role that can run sales/returns and look things up, but not manage
        // the business. Only the permissions the plan actually includes.
        const cashInChargePermissionActions = [
          'sales',
          'quotations',
          'customers',
          'view_product',
        ];

        const cashInChargePermissions = await tx.permission.findMany({
          where: {
            action: { in: cashInChargePermissionActions },
            id: { in: allowedPermissionIds },
          },
          select: { id: true },
        });

        if (cashInChargePermissions.length) {
          const cashInChargeRole = await tx.role.create({
            data: {
              name: 'Cash In Charge',
              is_admin: false,
              consumer_id: consumer.id,
            },
          });

          await tx.rolePermission.createMany({
            data: cashInChargePermissions.map((permission) => ({
              role_id: cashInChargeRole.id,
              permission_id: permission.id,
            })),
            skipDuplicates: true,
          });
        }

        // Step 5: Create default main branch
        const mainBranch = await tx.branch.create({
          data: {
            consumer_id: consumer.id,
            name: 'Main Branch',
            address: 'Main Branch',
            email: consumer.email,
            phone: consumer.phone,
            is_main: true,
            is_warehouse: false,
          },
        });

        // Step 6: Assign the main branch to the admin user
        await tx.userBranch.createMany({
          data: [{ user_id: user.id, branch_id: mainBranch.id }],
        });

        // Step 7: Initialize default receipt PDF settings
        await this.receiptPdfSettingService.initializeConsumerDefaults(
          consumer.id,
          user.id,
          tx,
        );

        return {
          message: 'Consumer, admin user, and permissions created successfully',
          consumer,
        };
      });
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error creating consumer for ${data.email}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create consumer',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async update(consumerId: number, data: UpdateConsumerDto) {
    // Only a rename can hit the list; an update that leaves the subdomain out is not checked
    assertSubdomainNotReserved(data.subdomain);
    try {
      const { password, plan_id, name, ...consumerData } = data;

      const adminUser = await this.prisma.user.findFirst({
        where: {
          consumer_id: consumerId,
          role: {
            name: 'Admin',
            is_admin: true,
            consumer_id: consumerId,
          },
        },
        include: {
          role: true,
        },
      });

      if (!adminUser) {
        throw new NotFoundException('Admin user not found for this consumer');
      }

      // One transaction: a plan change that failed half-way would leave the shop on one plan with the
      // permissions of another.
      await this.prisma.$transaction(async (tx) => {
        // Step 1: Update consumer (including plan, currency, terms if changed)
        await tx.consumer.update({
          where: { id: consumerId },
          data: {
            ...consumerData,
            ...(plan_id && { plan_id }),
          },
        });

        // Step 2: Update admin user info
        await tx.user.update({
          where: { id: adminUser.id },
          data: {
            name,
            email: data.email,
            ...(password && { password: bcryptjs.hashSync(password, 10) }),
          },
        });

        // Step 3: If plan_id was updated, bring every role in line with the new plan. ALL of the shop's roles
        // lose what the new plan (and its features) does not include, not only Admin, so a downgrade cannot leave
        // staff holding permissions the shop no longer pays for. The Admin role gets the full new set.
        if (plan_id) {
          await enforceEntitlements(tx, consumerId, { grantAdmin: true });
        }
      });

      if (plan_id) await this.featureService.invalidateConsumer(consumerId);

      return {
        message: 'Consumer, admin user, and permissions updated successfully',
      };
    } catch (error) {
      if (isClientError(error)) throw error;
      this.logger.error(
        `Error updating consumer for ${consumerId}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to update consumer',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Consumer listing for the admin table. Filters are explicit query params
   * rather than a client-supplied Prisma `where`, so the shape of the query is
   * fixed by the server.
   */
  async findAll(params: {
    search?: string;
    planId?: number;
    status?: 'active' | 'inactive';
    deleted?: boolean;
  }) {
    const { search, planId, status, deleted } = params;

    const now = new Date();

    // Active billing is based on the explicit inclusive coverage period.
    const billingWindow = {
      billing_from: { lte: now },
      billing_till: { gte: now },
    };

    try {
      const consumers = await this.prisma.consumer.findMany({
        where: {
          deleted_at: deleted ? { not: null } : null,
          ...(planId ? { plan_id: planId } : {}),
          ...(search
            ? {
                OR: [
                  'company_name',
                  'email',
                  'secondary_email',
                  'phone',
                  'subdomain',
                  'business_category',
                ].map((field) => ({
                  [field]: { contains: search, mode: 'insensitive' as const },
                })),
              }
            : {}),
          ...(status === 'active'
            ? { billing_logs: { some: billingWindow } }
            : {}),
          ...(status === 'inactive'
            ? { billing_logs: { none: billingWindow } }
            : {}),
        },
        include: {
          users: {
            select: { name: true, role: true },
            orderBy: { id: 'asc' },
          },
          plan: true,
          billing_logs: { orderBy: { id: 'asc' } },
          _count: { select: { Product: true } },
        },
        orderBy: { id: 'asc' },
      });

      return consumers.map((consumer) => {
        const billingLogs = [...consumer.billing_logs].sort(
          (a, b) => b.billing_till.getTime() - a.billing_till.getTime(),
        );
        const activeBilling = billingLogs.find(
          (log) => log.billing_from <= now && log.billing_till >= now,
        );

        return {
          ...consumer,
          has_active_billing: Boolean(activeBilling),
          billing_active_until: activeBilling?.billing_till ?? null,
          latest_billing_till: billingLogs[0]?.billing_till ?? null,
        };
      });
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error('Fetching consumers failed', errorStack(error));

      throw new HttpException(
        'Failed to fetch consumers',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Soft delete. The tenant keeps its subdomain and all of its data; use the
   * purge endpoint to erase it permanently.
   */
  async softDelete(id: number, deletedById?: number, reason?: string) {
    const existing = await this.prisma.consumer.findFirst({
      where: { id, deleted_at: null },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Consumer not found or already deleted');
    }

    try {
      await this.prisma.consumer.update({
        where: { id },
        data: {
          deleted_at: new Date(),
          deleted_by_id: deletedById ?? null,
          delete_reason: reason ?? null,
        },
      });

      return { success: true, soft_deleted: true };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Deleting consumer ${id} failed`, errorStack(error));

      throw new HttpException(
        'Failed to delete consumer',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async restore(id: number) {
    const existing = await this.prisma.consumer.findFirst({
      where: { id, deleted_at: { not: null } },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Consumer not found or is not deleted');
    }

    try {
      await this.prisma.consumer.update({
        where: { id },
        data: { deleted_at: null, deleted_by_id: null, delete_reason: null },
      });

      return { success: true, restored: true };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Restoring consumer ${id} failed`, errorStack(error));

      throw new HttpException(
        'Failed to restore consumer',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async checkSubdomain(value: string) {
    assertSubdomainNotReserved(value);
    try {
      const exists = await this.prisma.consumer.findUnique({
        where: { subdomain: value },
        select: { id: true },
      });
      return { available: !exists };
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error checking subdomain availability for ${value}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to check subdomain availability',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
