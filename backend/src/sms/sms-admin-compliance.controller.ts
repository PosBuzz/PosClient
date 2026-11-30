import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AdminPermission } from '../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../auth/guards/admin.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { SmsComplianceService } from './sms-compliance.service';
import {
  KeywordDto,
  MessageLogQueryDto,
  OptionalReasonDto,
  SetActiveDto,
  StatsQueryDto,
  WindowDto,
} from './sms-compliance.dto';
import { SmsControlsService } from './sms-controls.service';
import { SmsDeliveryService } from './sms-delivery.service';
import { SmsLogService } from './sms-log.service';
import { SmsMonitorService } from './sms-monitor.service';
import { SmsService } from './sms.service';

const adminId = (req: Request) => Number((req.user as { id: number }).id);
const day = (value: string | undefined) =>
  value ? new Date(value) : undefined;

/** Super-admin compliance: flagged-content review, banned keywords, the sending window, the master-balance monitor, and the platform message log. Permission `messaging`. */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.messaging])
@Controller('admin/messaging')
export class SmsAdminComplianceController {
  constructor(
    private readonly sms: SmsService,
    private readonly compliance: SmsComplianceService,
    private readonly controls: SmsControlsService,
    private readonly log: SmsLogService,
    private readonly monitor: SmsMonitorService,
    private readonly delivery: SmsDeliveryService,
  ) {}

  @Get('flagged')
  flagged() {
    return this.log.flagged();
  }

  @Post('flagged/:id/approve')
  approve(@Param('id') id: string, @Req() req: Request) {
    return this.sms.reviewHeld(id, { approve: true }, adminId(req));
  }

  @Post('flagged/:id/reject')
  reject(
    @Param('id') id: string,
    @Body() dto: OptionalReasonDto,
    @Req() req: Request,
  ) {
    return this.sms.reviewHeld(
      id,
      { approve: false, reason: dto.reason },
      adminId(req),
    );
  }

  @Get('keywords')
  keywords() {
    return this.compliance.listKeywords();
  }

  @Post('keywords')
  addKeyword(@Body() dto: KeywordDto, @Req() req: Request) {
    return this.compliance.addKeyword(dto.keyword, dto.category, adminId(req));
  }

  @Patch('keywords/:id')
  setKeyword(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetActiveDto,
    @Req() req: Request,
  ) {
    return this.compliance.setKeywordActive(id, dto.active, adminId(req));
  }

  @Get('controls/window')
  window() {
    return this.controls.window();
  }

  @Patch('controls/window')
  setWindow(@Body() dto: WindowDto, @Req() req: Request) {
    return this.controls.setWindow(
      {
        enabled: dto.enabled,
        startMinute: dto.start_minute,
        endMinute: dto.end_minute,
      },
      adminId(req),
    );
  }

  /** The latest hourly snapshot: what we hold at MiMSMS against what shops hold, and any alerts */
  @Get('master-monitor')
  async latestMonitor() {
    return { snapshot: await this.monitor.latest() };
  }

  @Post('master-monitor/run')
  runMonitor() {
    return this.monitor.check();
  }

  @Post('ledger/verify')
  verifyLedger() {
    return this.monitor.verifyLedger();
  }

  /** Runs one delivery-report round now (the worker does it every minute) */
  @Post('delivery/run')
  runDelivery() {
    return this.delivery.run();
  }

  @Get('messages')
  messages(@Query() query: MessageLogQueryDto) {
    return this.log.list(query.consumerId ?? null, {
      to: query.to,
      status: query.status,
      delivery: query.delivery,
      type: query.type,
      purpose: query.purpose,
      from: day(query.from),
      until: day(query.until),
      before: query.before === undefined ? undefined : BigInt(query.before),
      take: query.take,
    });
  }

  @Get('stats')
  stats(@Query() query: StatsQueryDto) {
    return this.log.stats(query.consumerId ?? null, query.from, query.to);
  }

  @Post('stats/rollup')
  async rollup() {
    return { rows: await this.log.rollup() };
  }
}
