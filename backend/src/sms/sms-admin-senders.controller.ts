import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AdminPermission } from '../auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from '../auth/guards/admin.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import {
  ApproveMaskingDto,
  AssignSenderDto,
  CreateSenderIdDto,
  FeeDto,
  ForwardMaskingDto,
  MaskingStatusQueryDto,
  ReasonDto,
  SetActiveDto,
} from './sms-compliance.dto';
import { SmsMaskingService } from './sms-masking.service';
import { SmsSenderService } from './sms-sender.service';

const adminId = (req: Request) => Number((req.user as { id: number }).id);

/** Super-admin sender IDs, assignments to shops, masking requests and the masking fee (PLAN section 22.3). Permission `messaging`. */
@UseGuards(AdminAuthGuard, PermissionsGuard)
@HasPermissions([AdminPermission.messaging])
@Controller('admin/messaging')
export class SmsAdminSendersController {
  constructor(
    private readonly senders: SmsSenderService,
    private readonly masking: SmsMaskingService,
  ) {}

  @Get('sender-ids')
  list() {
    return this.senders.list();
  }

  @Post('sender-ids')
  create(@Body() dto: CreateSenderIdDto, @Req() req: Request) {
    return this.senders.create(
      {
        sender: dto.sender,
        masked: dto.masked,
        shared: dto.shared,
        note: dto.note,
      },
      adminId(req),
    );
  }

  @Patch('sender-ids/:id')
  setActive(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetActiveDto,
    @Req() req: Request,
  ) {
    return this.senders.setActive(id, dto.active, adminId(req));
  }

  @Get('shops/:consumerId/sender-ids')
  shopSenders(@Param('consumerId', ParseIntPipe) consumerId: number) {
    return this.senders.listForShop(consumerId);
  }

  @Post('shops/:consumerId/sender-ids')
  assign(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Body() dto: AssignSenderDto,
    @Req() req: Request,
  ) {
    return this.senders.assign(
      consumerId,
      dto.sender_id,
      {
        transactional: dto.default_transactional,
        promotional: dto.default_promotional,
      },
      adminId(req),
    );
  }

  @Delete('shops/:consumerId/sender-ids/:senderId')
  unassign(
    @Param('consumerId', ParseIntPipe) consumerId: number,
    @Param('senderId', ParseIntPipe) senderId: number,
    @Req() req: Request,
  ) {
    return this.senders.unassign(consumerId, senderId, adminId(req));
  }

  @Get('masking-requests')
  maskingRequests(@Query() query: MaskingStatusQueryDto) {
    return this.masking.listAll(query.status);
  }

  @Get('masking-requests/:id')
  maskingRequest(@Param('id', ParseIntPipe) id: number) {
    return this.masking.getAny(id);
  }

  @Post('masking-requests/:id/forward')
  forward(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ForwardMaskingDto,
    @Req() req: Request,
  ) {
    return this.masking.forward(id, adminId(req), dto.note);
  }

  @Post('masking-requests/:id/approve')
  approve(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveMaskingDto,
    @Req() req: Request,
  ) {
    return this.masking.approve(id, adminId(req), {
      sender: dto.sender,
      note: dto.note,
      defaultTransactional: dto.default_transactional,
      defaultPromotional: dto.default_promotional,
    });
  }

  @Post('masking-requests/:id/reject')
  reject(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
    @Req() req: Request,
  ) {
    return this.masking.reject(id, adminId(req), dto.reason);
  }

  @Get('fees')
  fees() {
    return this.masking.fees();
  }

  @Put('fees/:code')
  setFee(
    @Param('code') code: string,
    @Body() dto: FeeDto,
    @Req() req: Request,
  ) {
    return this.masking.setFee(code, dto.amount_poisha, adminId(req));
  }
}
