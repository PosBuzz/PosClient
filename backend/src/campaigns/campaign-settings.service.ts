import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface CampaignSettingsView {
  attribution_days: number;
  automation_minute: number;
  quiet_start_minute: number | null;
  quiet_end_minute: number | null;
}

export const DEFAULT_CAMPAIGN_SETTINGS: CampaignSettingsView = {
  attribution_days: 7,
  automation_minute: 600,
  quiet_start_minute: null,
  quiet_end_minute: null,
};

const minute = (value: unknown) =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= 1439;

/** A shop's campaign rules (PLAN 23.5 and 23.6): the attribution window, the hour automations run, and quiet hours */
@Injectable()
export class CampaignSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(consumerId: number): Promise<CampaignSettingsView> {
    const row = await this.prisma.campaignSettings.findUnique({
      where: { consumer_id: consumerId },
    });
    return row
      ? {
          attribution_days: row.attribution_days,
          automation_minute: row.automation_minute,
          quiet_start_minute: row.quiet_start_minute,
          quiet_end_minute: row.quiet_end_minute,
        }
      : { ...DEFAULT_CAMPAIGN_SETTINGS };
  }

  async update(
    consumerId: number,
    change: Partial<CampaignSettingsView>,
  ): Promise<CampaignSettingsView> {
    const next = { ...(await this.get(consumerId)), ...change };
    if (
      !Number.isInteger(next.attribution_days) ||
      next.attribution_days < 1 ||
      next.attribution_days > 90
    ) {
      throw new BadRequestException(
        'Sales are counted for 1 to 90 days after a click or code.',
      );
    }
    if (!minute(next.automation_minute)) {
      throw new BadRequestException('Choose a time of day for automations.');
    }
    const start = next.quiet_start_minute;
    const end = next.quiet_end_minute;
    if ((start === null) !== (end === null)) {
      throw new BadRequestException(
        'Set both the start and the end of quiet hours, or neither.',
      );
    }
    if (start !== null && (!minute(start) || !minute(end))) {
      throw new BadRequestException('Choose valid quiet hours.');
    }
    await this.prisma.campaignSettings.upsert({
      where: { consumer_id: consumerId },
      create: { consumer_id: consumerId, ...next },
      update: next,
    });
    return next;
  }
}
