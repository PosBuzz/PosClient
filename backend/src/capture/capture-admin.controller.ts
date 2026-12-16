import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AdminPermission } from '../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../auth/guards/admin.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { CaptureAdminService } from './capture-admin.service';
import { CapturedIdParamDto, CapturedListQueryDto } from './capture.dto';

/**
 * Super-admin "Message preview" (D-140): what the staging server would have sent. Permission `messaging`. When capture is off
 * (production) the list is empty and says so, and no message can be opened.
 */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.messaging])
@Controller('admin/messaging/captured')
export class CaptureAdminController {
  constructor(private readonly capture: CaptureAdminService) {}

  @Get('status')
  status() {
    return this.capture.status();
  }

  @Get()
  list(@Query() query: CapturedListQueryDto) {
    return this.capture.list({
      channel: query.channel,
      q: query.q,
      page: query.page ?? 1,
      limit: query.limit ?? 25,
    });
  }

  @Get(':id')
  detail(@Param() params: CapturedIdParamDto) {
    return this.capture.detail(params.id);
  }
}
