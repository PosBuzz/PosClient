import { Module } from '@nestjs/common';
import { FeaturesModule } from '../common/features/features.module';
import { ConfigModule } from '../config/config.module';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { EmailModule } from '../email/email.module';
import { SmsCoreModule } from '../sms/sms-core.module';
import { AutomationEngineService } from './automation-engine.service';
import { AutomationService } from './automation.service';
import { CampaignEstimateService } from './campaign-estimate.service';
import { CampaignMessengerService } from './campaign-messenger.service';
import { CampaignReportService } from './campaign-report.service';
import { CampaignRunnerService } from './campaign-runner.service';
import { CampaignSettingsService } from './campaign-settings.service';
import { CampaignService } from './campaign.service';
import { EmailAllowanceService } from './email-allowance.service';
import { EmailOptOutService } from './email-opt-out.service';
import { MessageTemplateService } from './message-template.service';
import { PromoCodeService } from './promo-code.service';
import { SegmentService } from './segment.service';
import { ShortLinkService } from './short-link.service';

const SERVICES = [
  AutomationEngineService,
  AutomationService,
  CampaignEstimateService,
  CampaignMessengerService,
  CampaignReportService,
  CampaignRunnerService,
  CampaignSettingsService,
  CampaignService,
  EmailAllowanceService,
  EmailOptOutService,
  MessageTemplateService,
  PromoCodeService,
  SegmentService,
  ShortLinkService,
];

/** Everything but the HTTP routes: the API (via CampaignsModule) and the worker both import it */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    QueueModule,
    SmsCoreModule,
    EmailModule,
    FeaturesModule,
  ],
  providers: SERVICES,
  exports: SERVICES,
})
export class CampaignsCoreModule {}
