import { PortfolioContentService } from '../../src/portfolio/services/portfolio-content.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { getPrisma, resetDb, disconnect } from '../helpers/db';

describe('portfolio settings persistence', () => {
  const db = getPrisma();
  const service = new PortfolioContentService(db as unknown as PrismaService);
  beforeEach(resetDb);
  afterAll(disconnect);

  it('[BE-CMS-106] {PortfolioContentService.getSettings} {PortfolioContentService.updateSettings} {PortfolioContentService.publicContent} settings upsert one singleton and the public content is just the settings', async () => {
    expect(await service.getSettings()).toBeNull();
    const dto = {
      site_name: 'PosBuzz',
      title: 'Point of sale',
      description: 'Sales and stock',
      url: 'https://example.test',
      og_image: '/logo.png',
      author: 'Team',
      contact_email: 'contact@example.test',
      sales_email: 'sales@example.test',
      phone: '123',
      keywords: ['POS'],
    };
    expect(await service.updateSettings(dto)).toMatchObject({ id: 1, ...dto });
    await service.updateSettings({ ...dto, title: 'Updated' });
    expect(await db.portfolioSetting.count()).toBe(1);
    expect(await service.getSettings()).toMatchObject({ title: 'Updated' });
    expect(await service.publicContent()).toMatchObject({
      settings: { title: 'Updated' },
    });
    expect(Object.keys(await service.publicContent())).toEqual(['settings']);
  });
});
