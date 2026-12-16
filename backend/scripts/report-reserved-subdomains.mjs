// Read-only report: shops whose subdomain is on the reserved list (www, api, admin, ...). The admin API refuses
// such a name now, but a shop created earlier may still carry one; its store address could never be reached and
// its POS login host is ignored. Nothing is renamed here: decide per shop with the owner, then change the subdomain
// in the admin app (the new name must not be reserved).
//
//   DATABASE_URL=... node scripts/report-reserved-subdomains.mjs [--json]
//
// The list comes from contracts/fixtures/reserved-subdomains.json, which a unit test keeps equal to the backend list
// (backend/src/common/reserved-subdomains.ts). It runs one SELECT inside a read-only transaction.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export function loadReservedNames() {
  return JSON.parse(
    readFileSync(
      resolve(here, '../../contracts/fixtures/reserved-subdomains.json'),
      'utf8',
    ),
  );
}

export const CLASH_SQL = `
  SELECT id AS consumer_id, company_name, subdomain, (deleted_at IS NOT NULL) AS deleted
  FROM consumers
  WHERE lower(btrim(subdomain)) = ANY($1::text[])
  ORDER BY id`;

export function formatReport(rows) {
  if (!rows.length) {
    return 'No shop uses a reserved subdomain.\n';
  }
  const lines = [`${rows.length} shop(s) use a reserved subdomain:`, ''];
  for (const row of rows) {
    lines.push(
      `  shop ${row.consumer_id} (${row.company_name})  subdomain="${row.subdomain}"${row.deleted ? '  (deleted)' : ''}`,
    );
  }
  lines.push(
    '',
    'Nothing was changed. These shops cannot be reached by their address. Agree a new subdomain with each owner',
    'and change it in the admin app; the admin API refuses another reserved name.',
    '',
  );
  return lines.join('\n');
}

export async function loadClashes(prisma, names = loadReservedNames()) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      return tx.$queryRawUnsafe(CLASH_SQL, names);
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
    const rows = await loadClashes(prisma);
    process.stdout.write(
      process.argv.includes('--json')
        ? `${JSON.stringify(rows, null, 2)}\n`
        : formatReport(rows),
    );
  } finally {
    await prisma.$disconnect();
  }
}
