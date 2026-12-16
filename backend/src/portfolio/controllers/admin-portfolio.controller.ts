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
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AdminPermission } from 'src/auth/enums/adminPermissions.enum';
import { AdminAuthGuard } from 'src/auth/guards/admin.auth.guard';
import { PermissionsGuard } from 'src/auth/guards/permissions.guard';
import { HasPermissions } from 'src/decorators/hasPermissions.decorator';
import { UpdatePortfolioSettingsDto } from '../dto/portfolio-content.dto';
import {
  PortfolioLeadQueryDto,
  UpdatePortfolioLeadDto,
} from '../dto/portfolio-lead.dto';
import { PortfolioRevalidateInterceptor } from '../interceptors/portfolio-revalidate.interceptor';
import { PortfolioContentService } from '../services/portfolio-content.service';
import { PortfolioLeadService } from '../services/portfolio-lead.service';
import { PortfolioRevalidationService } from '../services/portfolio-revalidation.service';

@HasPermissions([AdminPermission.portfolio])
@UseGuards(AdminAuthGuard, PermissionsGuard)
@UseInterceptors(PortfolioRevalidateInterceptor)
@Controller('admin/portfolio')
export class AdminPortfolioController {
  constructor(
    private readonly content: PortfolioContentService,
    private readonly leads: PortfolioLeadService,
    private readonly revalidation: PortfolioRevalidationService,
  ) {}

  // ---------- Publishing ----------

  /** Manual "Publish now", for cache-busting without editing anything. */
  @Post('revalidate')
  revalidate() {
    return this.revalidation.trigger();
  }

  @Get('publish-status')
  publishStatus() {
    return { configured: this.revalidation.isConfigured };
  }

  // ---------- Settings ----------

  @Get('settings')
  getSettings() {
    return this.content.getSettings();
  }

  @Put('settings')
  updateSettings(@Body() dto: UpdatePortfolioSettingsDto) {
    return this.content.updateSettings(dto);
  }

  // ---------- Leads ----------

  // Declared before ':id' style routes so 'stats' is not read as an id.
  @Get('leads/stats')
  leadStats() {
    return this.leads.stats();
  }

  @Get('leads')
  listLeads(@Query() query: PortfolioLeadQueryDto) {
    return this.leads.findAll(query);
  }

  @Patch('leads/:id')
  updateLead(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePortfolioLeadDto,
  ) {
    return this.leads.update(id, dto);
  }

  @Delete('leads/:id')
  removeLead(@Param('id', ParseIntPipe) id: number) {
    return this.leads.remove(id);
  }
}
