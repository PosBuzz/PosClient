import { PrismaClient, SmsRoute } from '@prisma/client';

/** `resetDb` empties every table, including the prices the migration seeds, so tests that send SMS seed them again */
export async function seedSmsPrices(
  db: PrismaClient,
  prices: Partial<Record<SmsRoute, [number, number]>> = {},
) {
  const table: Record<SmsRoute, [number, number]> = {
    NONMASKED_PROMOTIONAL: [25, 6],
    NONMASKED_TRANSACTIONAL: [40, 6],
    MASKED_PROMOTIONAL: [60, 6],
    MASKED_TRANSACTIONAL: [60, 6],
    ...prices,
  };
  for (const [route, [price, fee]] of Object.entries(table)) {
    await db.smsPrice.upsert({
      where: { route: route as SmsRoute },
      update: { price_poisha: price, platform_fee_poisha: fee },
      create: {
        route: route as SmsRoute,
        price_poisha: price,
        platform_fee_poisha: fee,
      },
    });
  }
  await db.smsPlatformControl.upsert({
    where: { id: 1 },
    update: { promotional_paused: false, transactional_paused: false },
    create: { id: 1 },
  });
}
