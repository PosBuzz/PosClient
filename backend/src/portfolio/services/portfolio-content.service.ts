import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { UpdatePortfolioSettingsDto } from '../dto/portfolio-content.dto';

const SETTINGS_ID = 1;

@Injectable()
export class PortfolioContentService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Public reads ----------

  /**
   * What the marketing site reads: the Site Settings (name, URL, contact
   * details, SEO text). Page copy lives in the portfolio app itself.
   */
  async publicContent() {
    return { settings: await this.getSettings() };
  }

  // ---------- Settings ----------

  getSettings() {
    return this.prisma.portfolioSetting.findUnique({
      where: { id: SETTINGS_ID },
    });
  }

  updateSettings(dto: UpdatePortfolioSettingsDto) {
    return this.prisma.portfolioSetting.upsert({
      where: { id: SETTINGS_ID },
      update: { ...dto },
      create: { id: SETTINGS_ID, ...dto },
    });
  }
}
