// Read-only report: sales that are flagged both as an online order and as delivery-later,
// grouped per shop. Such sales break the rule behind the CHECK constraint
// "sales_not_online_and_delivery_later" (added NOT VALID, so they still exist and can no
// longer be updated until one of the two flags is cleared by hand).
//
//   DATABASE_URL=... node scripts/report-online-delivery-later.mjs [--json]
//
// It only runs one SELECT inside a read-only transaction; nothing is changed.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const VIOLATIONS_SQL = `
  SELECT s.consumer_id,
         c.company_name AS consumer_name,
         s.id AS sale_id,
         s.sale_number,
         s.sale_type,
         s.online_order_status,
         s.delivery_status,
         s.total_amount::float8 AS total_amount,
         s.created_at,
         (s.deleted_at IS NOT NULL) AS deleted
  FROM sales s
  JOIN consumers c ON c.id = s.consumer_id
  WHERE s.is_online_order AND s.is_delivery_later
  ORDER BY s.consumer_id, s.id`;

/** Groups report rows per shop: [{ consumer_id, consumer_name, sales: [...] }]. */
export function groupByConsumer(rows) {
  const shops = new Map();
  for (const row of rows) {
    if (!shops.has(row.consumer_id)) {
      shops.set(row.consumer_id, {
        consumer_id: row.consumer_id,
        consumer_name: row.consumer_name,
        sales: [],
      });
    }
    shops.get(row.consumer_id).sales.push(row);
  }
  return [...shops.values()];
}

export function formatReport(rows) {
  if (!rows.length) {
    return 'No sale is both an online order and delivery-later. The constraint can be validated.\n';
  }
  const lines = [
    `${rows.length} sale(s) are both an online order and delivery-later:`,
    '',
  ];
  for (const shop of groupByConsumer(rows)) {
    lines.push(
      `Shop ${shop.consumer_id} (${shop.consumer_name}): ${shop.sales.length} sale(s)`,
    );
    for (const sale of shop.sales) {
      lines.push(
        `  sale ${sale.sale_id} ${sale.sale_number}  ${sale.sale_type}  online=${sale.online_order_status ?? '-'}  delivery=${sale.delivery_status ?? '-'}  total=${sale.total_amount}${sale.deleted ? '  (deleted)' : ''}`,
      );
    }
    lines.push('');
  }
  lines.push(
    'The constraint blocks every update of a row that has both flags, so the app cannot cancel',
    'or finish these sales. Decide per sale which kind it really is and clear the other flag in',
    'SQL, for example:',
    '  UPDATE "sales" SET "is_online_order" = false, "online_order_status" = NULL WHERE "id" = <sale_id>;',
    '  UPDATE "sales" SET "is_delivery_later" = false, "delivery_status" = NULL WHERE "id" = <sale_id>;',
    'then finish or cancel it in the app as usual. When this report is empty, run:',
    '  ALTER TABLE "sales" VALIDATE CONSTRAINT "sales_not_online_and_delivery_later";',
    '',
  );
  return lines.join('\n');
}

export async function loadViolations(prisma) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      return tx.$queryRawUnsafe(VIOLATIONS_SQL);
    },
    { maxWait: 10000, timeout: 60000 },
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!process.env.DATABASE_URL) {
    console.error('Set DATABASE_URL to the database to inspect.');
    process.exit(2);
  }
  const { PrismaClient } = (await import('@prisma/client')).default;
  const prisma = new PrismaClient();
  try {
    const rows = await loadViolations(prisma);
    process.stdout.write(
      process.argv.includes('--json')
        ? `${JSON.stringify(groupByConsumer(rows), null, 2)}\n`
        : formatReport(rows),
    );
  } finally {
    await prisma.$disconnect();
  }
}
