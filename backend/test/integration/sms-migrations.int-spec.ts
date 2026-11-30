import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import { createAdmin } from '../factories';
import { disconnect, getPrisma, resetDb } from '../helpers/db';

const read = (folder: string) =>
  readFileSync(
    join(__dirname, '../../prisma/migrations', folder, 'migration.sql'),
    'utf8',
  );
async function run(
  db: PrismaClient,
  folder: string,
  only: (statement: string) => boolean = () => true,
) {
  const statements = read(folder)
    .replace(/--.*$/gm, '')
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter(Boolean)
    .filter(only);
  for (const statement of statements) await db.$executeRawUnsafe(statement);
}

describe('SMS data migrations (real database)', () => {
  const db = getPrisma();
  beforeEach(resetDb);
  afterAll(disconnect);

  it('[BE-SMS-180] the SMS core migration seeds the four starting prices and the single control row, with the 0.06 platform fee', async () => {
    await run(db, '20261130130000_sms_core', (s) => s.startsWith('INSERT'));
    const prices = await db.smsPrice.findMany();
    expect(
      Object.fromEntries(
        prices.map((p) => [p.route, [p.price_poisha, p.platform_fee_poisha]]),
      ),
    ).toEqual({
      MASKED_TRANSACTIONAL: [60, 6],
      MASKED_PROMOTIONAL: [60, 6],
      NONMASKED_TRANSACTIONAL: [40, 6],
      NONMASKED_PROMOTIONAL: [25, 6],
    });
    expect(await db.smsPlatformControl.findMany()).toEqual([
      expect.objectContaining({
        id: 1,
        promotional_paused: false,
        transactional_paused: false,
      }),
    ]);
  });

  it('[BE-SMS-181] the messaging permission goes to every super-admin role that holds billing, to no other role, and the migration is repeatable', async () => {
    const billing = await createAdmin(db, {}, [AdminPermission.billing]);
    const other = await createAdmin(db, {}, [AdminPermission.support]);
    await run(db, '20261130140000_super_admin_messaging_permission');
    await run(db, '20261130140000_super_admin_messaging_permission');
    const actionsOf = async (roleId: number) =>
      (
        await db.superAdminRolePermission.findMany({
          where: { role_id: roleId },
          include: { permission: true },
        })
      )
        .map((row) => row.permission.action)
        .sort();
    expect(await actionsOf(billing.role_id)).toEqual(['billing', 'messaging']);
    expect(await actionsOf(other.role_id)).toEqual(['support']);
    expect(
      await db.superAdminPermission.count({ where: { action: 'messaging' } }),
    ).toBe(1);
  });
});
