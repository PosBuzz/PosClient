import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminPermission } from '../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../auth/guards/admin.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { EmailSuppressionService } from './email-suppression.service';

/** What a super-admin with the `security` permission sees about undeliverable addresses (PLAN section 21.1 and 21.2) */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.security])
@Controller('admin/email')
export class EmailAdminController {
  constructor(
    private readonly suppression: EmailSuppressionService,
    private readonly prisma: PrismaService,
  ) {}

  /** Shop admins and super-admins whose address bounced or complained: they cannot get sign-in codes */
  @Get('flagged-admins')
  flaggedAdmins() {
    return this.suppression.listFlaggedAdmins();
  }

  /** The suppression list, newest first (at most 500 rows) */
  @Get('suppressions')
  suppressions() {
    return this.prisma.emailSuppression.findMany({
      orderBy: [{ last_event_at: 'desc' }, { id: 'desc' }],
      take: 500,
    });
  }
}
