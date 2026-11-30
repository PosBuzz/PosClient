import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { HasPermissions } from '../../decorators/hasPermissions.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminPermission } from '../enums/adminPermissions.enum';
import { AdminAuthGuard } from '../guards/admin.auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { ResetUserTwoFactorDto, SecuritySettingsDto } from './two-factor.dto';
import { TwoFactorService } from './two-factor.service';

/** Super-admin security controls (PLAN 21.2): the force-on setting and account recovery. All need `security`. */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.security])
@Controller('admin/security')
export class SecurityAdminController {
  constructor(
    private readonly twoFactor: TwoFactorService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('settings')
  async settings() {
    return { force_admin_two_factor: await this.twoFactor.forceAdminSetting() };
  }

  @Patch('settings')
  update(@Req() req: Request, @Body() dto: SecuritySettingsDto) {
    return this.twoFactor.setForceAdmins(
      Number((req.user as { id: number }).id),
      dto.force_admin_two_factor,
      req.ip,
    );
  }

  /** Reset a shop user's email confirmation, and optionally their email address and switch */
  @Post('users/:id/reset-two-factor')
  resetUser(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetUserTwoFactorDto,
  ) {
    return this.twoFactor.resetUser(
      Number((req.user as { id: number }).id),
      id,
      dto,
      req.ip,
    );
  }

  /** Another super-admin resets a locked-out super-admin */
  @Post('super-admins/:id/reset-two-factor')
  resetSuperAdmin(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    return this.twoFactor.resetSuperAdmin(
      Number((req.user as { id: number }).id),
      id,
      req.ip,
    );
  }

  /** Recent security events for one account, newest first */
  @Get('audit/:type/:id')
  async audit(
    @Param('type') type: string,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const rows = await this.prisma.securityAuditLog.findMany({
      where: {
        target_type: type === 'super-admin' ? 'SUPER_ADMIN' : 'USER',
        target_id: id,
      },
      orderBy: { id: 'desc' },
      take: 100,
    });
    // The id is a BigInt column, which JSON cannot carry (the response was a 500); ids stay far below 2^53
    return rows.map((row) => ({ ...row, id: Number(row.id) }));
  }
}
