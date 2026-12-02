import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
import { ClientAuthGuard } from '../auth/guards/client.auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { ConsumerPermission } from '../auth/enums/consumerPermissions.enum';
import { FeatureGuard } from '../common/features/feature.guard';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { GroupPermission } from '../common/features/permission-catalog';
import { RequireFeature } from '../common/features/require-feature.decorator';
import { HasPermissions } from '../decorators/hasPermissions.decorator';
import { normalizeBdMobile } from '../sms/sms-phone';
import { AutomationService } from './automation.service';
import { EmailAllowanceService } from './email-allowance.service';
import { CampaignEstimateService } from './campaign-estimate.service';
import { CampaignReportService } from './campaign-report.service';
import { CampaignSettingsService } from './campaign-settings.service';
import { CampaignService } from './campaign.service';
import {
  AutomationDto,
  CampaignDto,
  CampaignSettingsDto,
  EstimateDto,
  OccurrencesQueryDto,
  PromoCodeDto,
  PromoCodeQueryDto,
  PromoLookupDto,
  RecipientsQueryDto,
  SegmentDto,
  SegmentPreviewDto,
  TemplateDto,
  TestSendDto,
  UpdateAutomationDto,
  UpdateCampaignDto,
  UpdatePromoCodeDto,
  UpdateSegmentDto,
  UpdateTemplateDto,
} from './campaigns.dto';
import { MessageTemplateService } from './message-template.service';
import { PromoCodeService } from './promo-code.service';
import { SegmentService } from './segment.service';
import { TEMPLATE_VARIABLE_HELP } from './campaign-template';
import { TRIGGER_LABELS } from './automation-rules';

const consumerId = (req: Request) => Number(req.user.consumer_id);
const userId = (req: Request) => {
  const id = Number((req.user as { id?: number }).id);
  return Number.isInteger(id) ? id : null;
};

/** Campaigns (PLAN 23): the plan feature `campaigns`, and a permission on every route */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.campaigns)
@Controller('consumer/campaigns')
export class CampaignsController {
  constructor(
    private readonly campaigns: CampaignService,
    private readonly estimator: CampaignEstimateService,
    private readonly reports: CampaignReportService,
    private readonly allowances: EmailAllowanceService,
  ) {}

  @HasPermissions([GroupPermission.campaignsView])
  @Get('meta')
  meta() {
    return {
      variables: TEMPLATE_VARIABLE_HELP,
      triggers: TRIGGER_LABELS,
    };
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get()
  list(@Query('status') status: string | undefined, @Req() req: Request) {
    return this.campaigns.list(consumerId(req), status);
  }

  /** This month's campaign email allowance and how much of it is used (D-120); no limit gives `limit: null` */
  @HasPermissions([GroupPermission.campaignsView])
  @Get('email-allowance')
  emailAllowance(@Req() req: Request) {
    return this.allowances.status(consumerId(req));
  }

  /** Audience size and cost for a text and audience, live while the shop writes it */
  @HasPermissions([GroupPermission.campaignsCreate])
  @Post('estimate')
  @HttpCode(200)
  estimate(@Body() dto: EstimateDto, @Req() req: Request) {
    return this.estimator.estimate(consumerId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.campaigns.get(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Post()
  create(@Body() dto: CampaignDto, @Req() req: Request) {
    return this.campaigns.create(consumerId(req), userId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCampaignDto,
    @Req() req: Request,
  ) {
    return this.campaigns.update(consumerId(req), id, dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.campaigns.remove(consumerId(req), id);
    return { deleted: true };
  }

  // Sending needs the permission of the campaign's channel (SMS: campaigns.send, email: campaigns.send_email), which the guard
  // cannot choose; `assertCanSend` checks it first (D-112)
  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/test-send')
  @HttpCode(200)
  async testSend(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TestSendDto,
    @Req() req: Request,
  ) {
    await this.campaigns.assertCanSend(
      consumerId(req),
      id,
      req.user.permissions,
    );
    return this.campaigns.testSend(
      consumerId(req),
      id,
      { phone: dto.phone, email: dto.email },
      dto.idempotency_key,
    );
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/send')
  @HttpCode(200)
  async send(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.campaigns.assertCanSend(
      consumerId(req),
      id,
      req.user.permissions,
    );
    return this.campaigns.send(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/pause')
  @HttpCode(200)
  async pause(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.campaigns.assertCanSend(
      consumerId(req),
      id,
      req.user.permissions,
    );
    return this.campaigns.pause(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/resume')
  @HttpCode(200)
  async resume(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.campaigns.assertCanSend(
      consumerId(req),
      id,
      req.user.permissions,
    );
    return this.campaigns.resume(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.campaigns.assertCanSend(
      consumerId(req),
      id,
      req.user.permissions,
    );
    return this.campaigns.cancel(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id/runs')
  runs(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.campaigns.runs(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id/recipients')
  recipients(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: RecipientsQueryDto,
    @Req() req: Request,
  ) {
    return this.campaigns.recipients(consumerId(req), id, query);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id/report')
  report(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.reports.campaign(consumerId(req), id);
  }
}

/** Saved audiences */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.campaigns)
@Controller('consumer/audiences')
export class AudiencesController {
  constructor(private readonly segments: SegmentService) {}

  @HasPermissions([GroupPermission.campaignsView])
  @Get()
  list(@Req() req: Request) {
    return this.segments.list(consumerId(req));
  }

  /** How many people a set of rules reaches, live while the shop builds it */
  @HasPermissions([GroupPermission.campaignsCreate])
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: SegmentPreviewDto, @Req() req: Request) {
    return this.segments.count(
      consumerId(req),
      this.segments.clean(dto.filter),
    );
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.segments.get(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Post()
  create(@Body() dto: SegmentDto, @Req() req: Request) {
    return this.segments.create(consumerId(req), userId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSegmentDto,
    @Req() req: Request,
  ) {
    return this.segments.update(consumerId(req), id, dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.segments.remove(consumerId(req), id);
    return { deleted: true };
  }
}

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.campaigns)
@Controller('consumer/automations')
export class AutomationsController {
  constructor(
    private readonly automations: AutomationService,
    private readonly reports: CampaignReportService,
  ) {}

  @HasPermissions([GroupPermission.campaignsView])
  @Get()
  list(@Req() req: Request) {
    return this.automations.list(consumerId(req));
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.automations.get(consumerId(req), id);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Post()
  create(@Body() dto: AutomationDto, @Req() req: Request) {
    return this.automations.create(consumerId(req), userId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAutomationDto,
    @Req() req: Request,
  ) {
    return this.automations.update(consumerId(req), id, dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.automations.remove(consumerId(req), id);
    return { deleted: true };
  }

  // The permission of the automation's channel is checked in the service (D-132), as for campaigns
  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/activate')
  @HttpCode(200)
  activate(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.automations.activate(
      consumerId(req),
      id,
      req.user?.permissions,
    );
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Post(':id/pause')
  @HttpCode(200)
  pause(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.automations.pause(consumerId(req), id, req.user?.permissions);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id/occurrences')
  occurrences(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: OccurrencesQueryDto,
    @Req() req: Request,
  ) {
    return this.automations.occurrences(consumerId(req), id, query);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get(':id/report')
  report(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.reports.automation(consumerId(req), id);
  }
}

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.campaigns)
@Controller('consumer/promo-codes')
export class PromoCodesController {
  constructor(private readonly codes: PromoCodeService) {}

  @HasPermissions([GroupPermission.campaignsView])
  @Get()
  list(@Query() query: PromoCodeQueryDto, @Req() req: Request) {
    return this.codes.list(consumerId(req), query);
  }

  /** The counter or the website checks a code a customer gives (PLAN 25 P5) */
  @HasPermissions([ConsumerPermission.sales])
  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() dto: PromoLookupDto, @Req() req: Request) {
    return this.codes.lookup(consumerId(req), dto.code, {
      customerId: dto.customer_id ?? null,
      phone: dto.phone ? normalizeBdMobile(dto.phone) : null,
    });
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Post()
  create(@Body() dto: PromoCodeDto, @Req() req: Request) {
    return this.codes.create(consumerId(req), userId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePromoCodeDto,
    @Req() req: Request,
  ) {
    return this.codes.update(consumerId(req), id, dto);
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.codes.remove(consumerId(req), id);
    return { deleted: true };
  }
}

@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.campaigns)
@Controller('consumer/campaign-settings')
export class CampaignSettingsController {
  constructor(
    private readonly settings: CampaignSettingsService,
    private readonly reports: CampaignReportService,
  ) {}

  @HasPermissions([GroupPermission.campaignsView])
  @Get()
  get(@Req() req: Request) {
    return this.settings.get(consumerId(req));
  }

  @HasPermissions([GroupPermission.campaignsCreate])
  @Put()
  update(@Body() dto: CampaignSettingsDto, @Req() req: Request) {
    return this.settings.update(consumerId(req), dto);
  }

  @HasPermissions([GroupPermission.campaignsView])
  @Get('summary')
  summary(@Req() req: Request) {
    return this.reports.summary(consumerId(req));
  }
}

/** Saved texts: part of messaging (SMS or email, the same texts serve both), own permission to change them */
@UseGuards(ClientAuthGuard, FeatureGuard, PermissionsGuard)
@RequireFeature(FEATURE_KEYS.messagingSms, FEATURE_KEYS.messagingEmail)
@Controller('consumer/messaging/templates')
export class TemplatesController {
  constructor(private readonly templates: MessageTemplateService) {}

  @HasPermissions([GroupPermission.messagingView])
  @Get()
  list(@Req() req: Request) {
    return this.templates.list(consumerId(req));
  }

  @HasPermissions([GroupPermission.messagingTemplates])
  @Post()
  create(@Body() dto: TemplateDto, @Req() req: Request) {
    return this.templates.create(consumerId(req), userId(req), dto);
  }

  @HasPermissions([GroupPermission.messagingTemplates])
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTemplateDto,
    @Req() req: Request,
  ) {
    return this.templates.update(consumerId(req), id, dto);
  }

  @HasPermissions([GroupPermission.messagingTemplates])
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.templates.remove(consumerId(req), id);
    return { deleted: true };
  }
}
