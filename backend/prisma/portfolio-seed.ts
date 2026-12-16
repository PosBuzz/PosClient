import { PrismaClient } from '@prisma/client';

/**
 * Initial Site Settings for the marketing site (name, URL, contact details,
 * SEO text). The upsert has an empty `update`, so re-running the seed never
 * overwrites edits made by an admin in the dashboard.
 */
export async function seedPortfolio(prisma: PrismaClient) {
  await prisma.portfolioSetting.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      site_name: 'PosBuzz',
      title: 'PosBuzz: POS software for shops in Bangladesh',
      description:
        'Sell, track stock, and manage dues for any shop. Barcode billing, batches and expiry, returns, branches and online orders in one POS.',
      url: 'https://posbuzz.com',
      og_image: 'https://posbuzz.com/og-image.png',
      author: 'PosBuzz Technologies',
      contact_email: 'info@posbuzz.com',
      sales_email: 'info@posbuzz.com',
      phone: '+880-1829-898981',
      address: 'Dhaka, Bangladesh',
      keywords: [
        'PosBuzz',
        'POS software Bangladesh',
        'shop inventory software',
        'bKash POS',
        'barcode billing',
      ],
    },
  });
}
