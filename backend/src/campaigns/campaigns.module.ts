import { Module } from '@nestjs/common';
import { CampaignsCoreModule } from './campaigns-core.module';
import {
  AudiencesController,
  AutomationsController,
  CampaignSettingsController,
  CampaignsController,
  PromoCodesController,
  TemplatesController,
} from './campaigns.controller';
import {
  ShortLinkController,
  ShortLinkPublicController,
} from './short-link.controller';

/** The HTTP side of campaigns: the shop's routes and the public short links (the worker imports CampaignsCoreModule only) */
@Module({
  imports: [CampaignsCoreModule],
  controllers: [
    CampaignsController,
    AudiencesController,
    AutomationsController,
    PromoCodesController,
    CampaignSettingsController,
    TemplatesController,
    ShortLinkController,
    ShortLinkPublicController,
  ],
  exports: [CampaignsCoreModule],
})
export class CampaignsModule {}
