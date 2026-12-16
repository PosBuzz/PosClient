import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PortfolioLeadStatus } from '@prisma/client';
import { EmailService } from 'src/email/email.service';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  CreatePortfolioLeadDto,
  PortfolioLeadQueryDto,
  UpdatePortfolioLeadDto,
} from '../dto/portfolio-lead.dto';

@Injectable()
export class PortfolioLeadService {
  private readonly logger = new Logger(PortfolioLeadService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly email?: EmailService,
  ) {}

  async create(dto: CreatePortfolioLeadDto) {
    // Honeypot hit: accept the request so the bot sees success, store nothing.
    if (dto.company_website) {
      this.logger.warn(`Discarded honeypot lead from ${dto.phone}`);
      return { success: true };
    }

    const phone = dto.phone.trim();
    const digits = phone.replace(/\D/g, '');
    // A repeat from the same number is kept and flagged, never silently dropped.
    const recent = await this.prisma.portfolioLead.findMany({
      where: { created_at: { gte: new Date(Date.now() - 24 * 3600 * 1000) } },
      select: { phone: true },
    });
    const tail = digits.slice(-10);
    const earlier = recent.filter(
      (row) => (row.phone ?? '').replace(/\D/g, '').slice(-10) === tail,
    ).length;

    const lead = await this.prisma.portfolioLead.create({
      data: {
        type: dto.type,
        name: dto.name.trim(),
        email: dto.email?.trim().toLowerCase() || null,
        phone,
        notes: earlier
          ? `Repeat request: ${earlier} earlier in the last 24 hours.`
          : null,
        business_name: dto.business_name?.trim() || null,
        industry: dto.industry?.trim() || null,
        locations: dto.locations?.trim() || null,
        message: dto.message?.trim() || null,
        source_page: dto.source_page?.trim() || null,
      },
    });

    // The lead is saved first; an alert failure must never lose or fail it.
    await this.alertStaff(lead).catch((error) =>
      this.logger.warn(
        `New-lead alert failed for lead ${lead.id}: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );

    return { success: true };
  }

  /** Emails the sales address from the portfolio settings so a callback request is seen without opening the admin app. */
  private async alertStaff(lead: {
    id: number;
    name: string;
    phone: string | null;
    industry: string | null;
    source_page: string | null;
    type: string;
  }) {
    if (!this.email) return;
    const settings = await this.prisma.portfolioSetting.findUnique({
      where: { id: 1 },
      select: { sales_email: true },
    });
    if (!settings?.sales_email) return;

    const esc = (v: string) =>
      v.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const lines = [
      `Name: ${lead.name}`,
      `Phone: ${lead.phone ?? ''}`,
      lead.industry ? `Shop type: ${lead.industry}` : null,
      lead.source_page ? `Page: ${lead.source_page}` : null,
    ].filter((l): l is string => !!l);

    await this.email.send({
      to: settings.sales_email,
      subject: `New PosBuzz request: ${lead.name} ${lead.phone ?? ''}`.trim(),
      text: `${lines.join('\n')}\n\nCall them back, then mark the lead Contacted in the admin app (Portfolio Site > Leads).`,
      html: `<p>${lines.map(esc).join('<br>')}</p><p>Call them back, then mark the lead Contacted in the admin app (Portfolio Site &gt; Leads).</p>`,
      kind: 'portfolio-lead',
    });
  }

  findAll(query: PortfolioLeadQueryDto) {
    return this.prisma.portfolioLead.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.type ? { type: query.type } : {}),
        ...(query.search
          ? {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { email: { contains: query.search, mode: 'insensitive' } },
                { phone: { contains: query.search } },
                {
                  business_name: {
                    contains: query.search,
                    mode: 'insensitive',
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.take && query.take > 0 ? Math.min(query.take, 500) : 200,
    });
  }

  async stats() {
    const grouped = await this.prisma.portfolioLead.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const byStatus = Object.fromEntries(
      grouped.map((row) => [row.status, row._count._all]),
    ) as Record<PortfolioLeadStatus, number | undefined>;

    const since = new Date();
    since.setDate(since.getDate() - 7);

    return {
      total: grouped.reduce((sum, row) => sum + row._count._all, 0),
      new: byStatus.NEW || 0,
      won: byStatus.WON || 0,
      last_7_days: await this.prisma.portfolioLead.count({
        where: { created_at: { gte: since } },
      }),
      by_status: byStatus,
    };
  }

  async update(id: number, dto: UpdatePortfolioLeadDto) {
    const lead = await this.prisma.portfolioLead.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!lead) throw new NotFoundException('Lead not found');

    return this.prisma.portfolioLead.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
      },
    });
  }

  async remove(id: number) {
    const lead = await this.prisma.portfolioLead.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!lead) throw new NotFoundException('Lead not found');
    await this.prisma.portfolioLead.delete({ where: { id } });
    return { success: true };
  }
}
