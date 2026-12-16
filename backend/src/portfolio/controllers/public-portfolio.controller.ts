import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { CreatePortfolioLeadDto } from '../dto/portfolio-lead.dto';
import { PortfolioContentService } from '../services/portfolio-content.service';
import { PortfolioLeadService } from '../services/portfolio-lead.service';

/**
 * Unauthenticated endpoints consumed by the Next.js marketing site.
 * `/api/v1/public/*` is exempt from CSRF (see main.ts).
 */
@Controller('public/portfolio')
export class PublicPortfolioController {
  constructor(
    private readonly content: PortfolioContentService,
    private readonly leads: PortfolioLeadService,
  ) {}

  @Get('content')
  allContent() {
    return this.content.publicContent();
  }

  @Get('settings')
  settings() {
    return this.content.getSettings();
  }

  @Post('leads')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 3600 * 1000 } })
  createLead(@Body() dto: CreatePortfolioLeadDto) {
    return this.leads.create(dto);
  }
}
