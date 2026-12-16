import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, batchOf, bootDomain, newWorld } from '../helpers/domain';

const backend = resolve(__dirname, '../..');
const CONSTRAINT = 'sales_not_online_and_delivery_later';

describe('online order and delivery-later are mutually exclusive', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;

  beforeAll(async () => {
    boot = await bootDomain();
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
  });
  afterEach(() => w.check());

  const stocked = () =>
    w.stock({ price: 100, batches: [{ qty: 10, cost: 40 }] });
  const dbError = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: any) => String(e?.message ?? e),
    );

  it('[BE-SALE-078] {SalesService.create} a sale ticked as online order and delivery-later is refused with nothing written or reserved', async () => {
    const v = await stocked();
    const error: any = await w
      .sell([{ variant: v, qty: 2 }], {
        is_online_order: true,
        is_delivery_later: true,
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.message).toBe(
      'A sale cannot be both an online order and a delivery-later sale. Choose one.',
    );
    expect(await db.sale.count()).toBe(
      1, // only the bystander's setup sale
    );
    const batch = await db.inventoryBatch.findFirstOrThrow({
      where: { variant_id: v.id },
    });
    expect(await batchOf(db, batch.id)).toMatchObject({
      quantity: 10,
      reserved_quantity: 0,
    });

    // each flag alone still works
    const online = await w.sell([{ variant: v, qty: 1 }], {
      is_online_order: true,
    });
    const later = await w.sell([{ variant: v, qty: 1 }], {
      is_delivery_later: true,
    });
    expect(online).toMatchObject({ is_online_order: true });
    expect(later).toMatchObject({
      is_delivery_later: true,
      delivery_status: 'PENDING',
    });
  });

  it('[BE-SCHEMA-009] the database refuses a sale that is both, on insert and on update, and the constraint is NOT VALID', async () => {
    const v = await stocked();
    const later = await w.sell([{ variant: v, qty: 1 }], {
      is_delivery_later: true,
    });
    const online = await w.sell([{ variant: v, qty: 1 }], {
      is_online_order: true,
    });
    expect(
      await dbError(
        db.$executeRawUnsafe(
          `UPDATE sales SET is_online_order = true WHERE id = ${later.id}`,
        ),
      ),
    ).toContain(CONSTRAINT);
    expect(
      await dbError(
        db.$executeRawUnsafe(
          `UPDATE sales SET is_delivery_later = true WHERE id = ${online.id}`,
        ),
      ),
    ).toContain(CONSTRAINT);
    expect(
      await dbError(
        db.sale.create({
          data: {
            sale_number: 'S-BOTH',
            consumer_id: w.tenant.consumer.id,
            branch_id: w.tenant.branches[0].id,
            user_id: w.tenant.adminUser.id,
            subtotal: 0,
            total_amount: 0,
            is_online_order: true,
            is_delivery_later: true,
          },
        }),
      ),
    ).toContain(CONSTRAINT);
    const [row] = await db.$queryRaw<{ convalidated: boolean }[]>`
      SELECT convalidated FROM pg_constraint WHERE conname = ${CONSTRAINT}`;
    // NOT VALID keeps old rows from blocking the migration; VALIDATE comes after the cleanup
    expect(row).toEqual({ convalidated: false });
  });

  it('[BE-SCHEMA-010] the cleanup report lists sales that are both per shop, read-only, and says so when none are left', async () => {
    const run = (...args: string[]) =>
      execFileSync(
        'node',
        ['scripts/report-online-delivery-later.mjs', ...args],
        {
          cwd: backend,
          encoding: 'utf8',
          env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL! },
        },
      );
    const v = await stocked();
    const clean = run();
    expect(clean).toContain(
      'No sale is both an online order and delivery-later',
    );

    const mine = await w.sell([{ variant: v, qty: 1 }], {
      is_delivery_later: true,
    });
    // A row that predates the constraint: lift it, plant the row, put it back as NOT VALID
    await db.$executeRawUnsafe(
      `ALTER TABLE sales DROP CONSTRAINT ${CONSTRAINT}`,
    );
    try {
      await db.$executeRawUnsafe(
        `UPDATE sales SET is_online_order = true WHERE id = ${mine.id}`,
      );
      await db.$executeRawUnsafe(
        `ALTER TABLE sales ADD CONSTRAINT ${CONSTRAINT} CHECK (NOT (is_online_order AND is_delivery_later)) NOT VALID`,
      );
      // an old row blocks its own updates until it is closed by hand
      expect(
        await dbError(
          db.$executeRawUnsafe(
            `UPDATE sales SET notes = 'x' WHERE id = ${mine.id}`,
          ),
        ),
      ).toContain(CONSTRAINT);

      const before = await db.sale.findUniqueOrThrow({
        where: { id: mine.id },
      });
      const text = run();
      expect(text).toContain(
        '1 sale(s) are both an online order and delivery-later',
      );
      expect(text).toContain(
        `Shop ${w.tenant.consumer.id} (${w.tenant.consumer.company_name}): 1 sale(s)`,
      );
      expect(text).toContain(`sale ${mine.id} ${mine.sale_number}`);
      const json = JSON.parse(run('--json'));
      expect(json).toHaveLength(1);
      expect(json[0].consumer_id).toBe(w.tenant.consumer.id);
      expect(json[0].sales.map((s: any) => s.sale_id)).toEqual([mine.id]);
      // the report changed nothing
      expect(
        await db.sale.findUniqueOrThrow({ where: { id: mine.id } }),
      ).toEqual(before);
    } finally {
      await db.$executeRawUnsafe(
        `ALTER TABLE sales DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
      );
      await db.$executeRawUnsafe(
        `UPDATE sales SET is_online_order = false WHERE id = ${mine.id}`,
      );
      await db.$executeRawUnsafe(
        `ALTER TABLE sales ADD CONSTRAINT ${CONSTRAINT} CHECK (NOT (is_online_order AND is_delivery_later)) NOT VALID`,
      );
    }
  });
});
