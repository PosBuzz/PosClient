import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as bcryptjs from 'bcryptjs';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateRoleDto } from '../dtos/create-role.dto';
import { CreateUserDto } from '../dtos/create-user.dto';
import { UpdateRoleDto } from '../dtos/update-role.dto';
import { UpdateUserDto } from '../dtos/update-user.dto';
import { errorStack } from '../../../common/utils/error.util';
import { isClientError } from '../../../common/errors/client-error';
import {
  loadAllowedPermissionIds,
  loadEffectiveFeatures,
} from '../../../common/features/entitlements';
import { shopRequirements } from '../../../common/features/permission-dependencies';
import {
  actionsOf,
  assertRequirementsMet,
} from '../../../common/features/permission-requirements';

/** Password and refresh-token hashes must never leave the server. */
function withoutSecrets<
  T extends { password?: unknown; refresh_token?: unknown },
>(user: T): Omit<T, 'password' | 'refresh_token'> {
  const { password: _password, refresh_token: _refreshToken, ...safe } = user;
  return safe;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);
  constructor(private prisma: PrismaService) {}

  /**
   * Permissions this shop can give to a role, for the role editor: those its plan includes (plus add-ons from
   * overrides) whose required feature the shop has. `label` stays the raw action for older clients; `title`,
   * `module` and `description` drive the grouped, readable editor.
   */
  async permissionOptions(consumer_id: number) {
    try {
      const features = await loadEffectiveFeatures(this.prisma, consumer_id);
      const allowedIds = await loadAllowedPermissionIds(
        this.prisma,
        consumer_id,
        features,
      );
      const permissions = await this.prisma.permission.findMany({
        where: { id: { in: allowedIds } },
        orderBy: { id: 'asc' },
      });

      return permissions.map((p) => ({
        label: p.action,
        value: p.id,
        action: p.action,
        module: p.module,
        title: p.label ?? p.action,
        description: p.description,
        feature_key: p.feature_key,
        alt_feature_keys: p.alt_feature_keys,
        // what the permission needs and why (D-130); the role maker flags a missing one. Of the plan features it
        // needs, only the ones this shop lacks are listed (the shop cannot add one; the role maker says so).
        requires: shopRequirements(p.action, features),
      }));
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching permission options for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch permission options',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  /** A role id sent by the client must be one of this shop's roles. */
  private async assertRoleOwned(
    roleId: number | undefined,
    consumerId: number,
  ) {
    if (roleId === undefined || roleId === null) return undefined;
    const role = await this.prisma.role.findFirst({
      where: { id: roleId, consumer_id: consumerId },
      select: { id: true, is_admin: true },
    });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  /** Branch ids sent by the client must be this shop's branches. */
  private async assertBranchesOwned(
    branchIds: number[] | undefined,
    consumerId: number,
  ) {
    const ids = [...new Set(branchIds ?? [])];
    if (!ids.length) return;
    const found = await this.prisma.branch.count({
      where: { id: { in: ids }, consumer_id: consumerId },
    });
    if (found !== ids.length) throw new NotFoundException('Branch not found');
  }

  /**
   * A role may only grant what the shop is entitled to: what its plan includes, limited to permissions whose
   * feature the plan (or an override) has.
   */
  private async assertWithinPlan(
    permissionIds: number[] | undefined,
    consumerId: number,
  ) {
    const ids = [...new Set(permissionIds ?? [])];
    if (!ids.length) return;
    const allowed = new Set(
      await loadAllowedPermissionIds(
        this.prisma,
        consumerId,
        await loadEffectiveFeatures(this.prisma, consumerId),
      ),
    );
    if (!ids.every((id) => allowed.has(id))) {
      throw new BadRequestException(
        'One or more permissions are not included in your plan',
      );
    }
  }

  async getRoles(consumer_id: number) {
    try {
      return await this.prisma.role.findMany({
        where: { consumer_id },
        include: {
          permissions: {
            include: {
              permission: true,
            },
          },
        },
      });
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching roles for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch roles',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async deleteRole(id: number, consumer_id: number) {
    try {
      // Users of a deleted role would be deleted with it, so a role that is
      // still in use, and the shop's Admin role, are never deleted.
      const role = await this.prisma.role.findFirst({
        where: { consumer_id, id },
        select: { is_admin: true, _count: { select: { users: true } } },
      });
      if (!role) throw new NotFoundException('Role not found');
      if (role.is_admin) {
        throw new BadRequestException('The Admin role cannot be deleted');
      }
      if (role._count.users > 0) {
        throw new BadRequestException(
          `This role is still assigned to ${role._count.users} user(s). Move them to another role first.`,
        );
      }

      const result = await this.prisma.role.delete({
        where: { consumer_id, id },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error deleting role with ID ${id} for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to delete role',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  /** The permissions a role holds must come with what they need, and the shop's features must cover them (D-130) */
  private async assertRequirements(
    permissionIds: number[] | undefined,
    consumerId: number,
  ) {
    if (permissionIds === undefined) return;
    const ids = [...new Set(permissionIds)];
    assertRequirementsMet(
      await actionsOf(this.prisma, ids),
      (await loadEffectiveFeatures(this.prisma, consumerId)).keys(),
      'role',
    );
  }

  async createRole(dto: CreateRoleDto, consumer_id: number) {
    try {
      await this.assertWithinPlan(dto.permission_ids, consumer_id);
      await this.assertRequirements(dto.permission_ids, consumer_id);
      const result = await this.prisma.role.create({
        data: {
          consumer_id,
          name: dto.name,
          permissions: {
            create: dto.permission_ids.map((id) => ({
              permission_id: id,
            })),
          },
        },
        include: {
          permissions: {
            include: {
              permission: true,
            },
          },
        },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error creating role for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create role',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async getUsers(
    consumer_id: number,
    search_text?: string | null,
    role_id?: number,
    branch_id?: number,
  ) {
    try {
      const users = await this.prisma.user.findMany({
        where: {
          consumer_id,
          ...(search_text && {
            OR: [
              { name: { contains: search_text, mode: 'insensitive' } },
              { email: { contains: search_text, mode: 'insensitive' } },
            ],
          }),
          ...(role_id && { role_id }),
          ...(branch_id && { branches: { some: { branch_id } } }),
        },
        include: {
          role: true,
          branches: {
            include: {
              branch: true,
            },
          },
        },
      });
      return users.map(withoutSecrets);
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error fetching users for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to fetch users',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async deleteUser(id: number, consumer_id: number) {
    try {
      const result = await this.prisma.user.delete({
        where: { consumer_id, id },
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error deleting user with ID ${id} for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to delete user',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async createUser(dto: CreateUserDto, consumer_id: number) {
    try {
      const ownedRole = await this.assertRoleOwned(dto.role_id, consumer_id);
      await this.assertBranchesOwned(dto.branch_ids, consumer_id);
      const hashedPassword = await bcryptjs.hash(dto.password, 10);

      // Use transaction to create user and assign branches
      const result = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            consumer_id,
            email: dto.email,
            name: dto.name,
            password: hashedPassword,
            role_id: dto.role_id,
            // Two-step login is on by default for Admin roles and off for others (PLAN 21.2)
            two_factor_enabled: ownedRole?.is_admin === true,
          },
          include: {
            role: true,
          },
        });

        // Assign branches if provided
        if (dto.branch_ids && dto.branch_ids.length > 0) {
          await tx.userBranch.createMany({
            data: dto.branch_ids.map((branch_id) => ({
              user_id: user.id,
              branch_id,
            })),
          });
        } else {
          // If no branches specified, check if user is admin and assign all branches
          const role = await tx.role.findUnique({
            where: { id: dto.role_id },
            select: { is_admin: true },
          });

          if (role?.is_admin) {
            // Get all branches for this consumer
            const branches = await tx.branch.findMany({
              where: { consumer_id },
              select: { id: true },
            });

            if (branches.length > 0) {
              await tx.userBranch.createMany({
                data: branches.map((branch) => ({
                  user_id: user.id,
                  branch_id: branch.id,
                })),
              });
            }
          }
        }

        // Return user with branch information
        const userWithBranches = await tx.user.findUnique({
          where: { id: user.id },
          include: {
            role: true,
            branches: {
              include: {
                branch: true,
              },
            },
          },
        });

        return userWithBranches ? withoutSecrets(userWithBranches) : null;
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(
        `Error creating user for consumer ${consumer_id}`,
        errorStack(error),
      );
      throw new HttpException(
        'Failed to create user',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async updateRole(id: number, dto: UpdateRoleDto, consumer_id: number) {
    try {
      const owned = await this.assertRoleOwned(id, consumer_id);
      await this.assertWithinPlan(dto.permission_ids, consumer_id);
      // An Admin role is exempt: it holds everything the plan gives
      if (!owned?.is_admin) {
        await this.assertRequirements(dto.permission_ids, consumer_id);
      }
      const updatedRole = await this.prisma.role.update({
        where: { id },
        data: {
          name: dto.name,
        },
      });

      if (dto.permission_ids) {
        // Remove existing permissions
        await this.prisma.rolePermission.deleteMany({
          where: { role_id: id },
        });

        // Re-add permissions
        await this.prisma.rolePermission.createMany({
          data: dto.permission_ids.map((pid) => ({
            role_id: id,
            permission_id: pid,
          })),
        });
      }

      // Get consumer_id for cache invalidation
      await this.prisma.role.findUnique({
        where: { id },
        select: { consumer_id: true },
      });

      return updatedRole;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Error updating role with ID ${id}`, errorStack(error));
      throw new HttpException(
        'Failed to update role',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async updateUser(id: number, dto: UpdateUserDto, consumer_id: number) {
    try {
      const target = await this.prisma.user.findFirst({
        where: { id, consumer_id },
        select: { id: true, email: true },
      });
      if (!target) throw new NotFoundException('User not found');
      await this.assertRoleOwned(dto.role_id, consumer_id);
      await this.assertBranchesOwned(dto.branch_ids, consumer_id);
      let hashedPassword: string | undefined = undefined;
      if (dto.password) {
        hashedPassword = await bcryptjs.hash(dto.password, 10);
      }

      // Use transaction to update user and branch assignments
      const result = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id },
          data: {
            email: dto.email,
            // A new address has not proved it can receive mail
            ...(dto.email !== undefined &&
            dto.email.toLowerCase() !== target.email.toLowerCase()
              ? { email_confirmed_at: null }
              : {}),
            name: dto.name,
            password: hashedPassword,
            role_id: dto.role_id,
          },
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            consumer_id: true,
          },
        });

        // Handle branch assignments if provided
        if (dto.branch_ids !== undefined) {
          // Remove existing branch assignments
          await tx.userBranch.deleteMany({
            where: { user_id: id },
          });

          // Add new branch assignments
          if (dto.branch_ids.length > 0) {
            await tx.userBranch.createMany({
              data: dto.branch_ids.map((branch_id) => ({
                user_id: id,
                branch_id,
              })),
            });
          }
        } else {
          // If no branch_ids provided, check if user is admin and assign all branches
          const role = await tx.role.findUnique({
            where: { id: dto.role_id || user.role.id },
            select: { is_admin: true },
          });

          if (role?.is_admin) {
            // Remove existing branch assignments first
            await tx.userBranch.deleteMany({
              where: { user_id: id },
            });

            // Get all branches for this consumer
            const branches = await tx.branch.findMany({
              where: { consumer_id: user.consumer_id },
              select: { id: true },
            });

            if (branches.length > 0) {
              await tx.userBranch.createMany({
                data: branches.map((branch) => ({
                  user_id: id,
                  branch_id: branch.id,
                })),
              });
            }
          }
        }

        // Return user with branch information
        const userWithBranches = await tx.user.findUnique({
          where: { id },
          include: {
            role: true,
            branches: {
              include: {
                branch: true,
              },
            },
          },
        });

        return userWithBranches ? withoutSecrets(userWithBranches) : null;
      });

      return result;
    } catch (error) {
      if (isClientError(error)) {
        throw error;
      }
      this.logger.error(`Error updating user with ID ${id}`, errorStack(error));
      throw new HttpException(
        'Failed to update user',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
