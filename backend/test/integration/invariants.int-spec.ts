import { createTestApp } from '../helpers/app';
import { getPrisma, resetDb, disconnect } from '../helpers/db';
import {
  assertInvariants,
  findViolations,
  snapshotTenant,
} from '../helpers/invariants';
import { createTenant, createStockedVariant, buildSaleDto } from '../factories';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { PaymentMethod } from '../../src/consumer/sales/dto/create-sale.dto';

describe('invariant net self-test', () => {
  const db = getPrisma();
  let app: Awaited<ReturnType<typeof createTestApp>>['app'];
  let sales: SalesService;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    sales = app.get(SalesService, { strict: false });
  });
  afterAll(async () => {
    await app.close();
    await disconnect();
  });

  async function scenario() {
    await resetDb();
    const tenant = await createTenant(db);
    const bystander = await createTenant(db);
    const variant = await createStockedVariant(db, tenant, {
      price: 100,
      taxPercent: 5,
      batches: [{ qty: 10, cost: 40 }],
    });
    const other = await createStockedVariant(db, bystander, {
      price: 50,
      batches: [{ qty: 5, cost: 20 }],
    });
    const sell = async (t: typeof tenant, v: typeof variant, qty: number) => {
      const dto = buildSaleDto(t, [{ variant: v, qty }]);
      const total = dto.items.reduce((s, i) => s + Number(i.line_total), 0);
      dto.payments = [{ payment_method: PaymentMethod.CASH, amount: total }];
      return sales.create(dto, t.consumer.id, t.adminUser.id) as Promise<any>;
    };
    const sale = await sell(tenant, variant, 2);
    await sell(bystander, other, 1);
    return { tenant, bystander, variant, sale };
  }

  it('[BE-NET-001] a clean scenario has no violations', async () => {
    const { bystander } = await scenario();
    const before = await snapshotTenant(db, bystander.consumer.id);
    await assertInvariants(db, { consumerId: bystander.consumer.id, before });
  });

  it('[BE-NET-002] a batch quantity edited without an audit row is reported (INV-01)', async () => {
    const { variant } = await scenario();
    await db.$executeRawUnsafe(
      `UPDATE inventory_batches SET quantity = quantity + 1 WHERE variant_id = ${variant.id}`,
    );
    const ids = (await findViolations(db)).map((v) => v.id);
    expect(ids).toEqual(expect.arrayContaining(['INV-01', 'INV-04']));
  });

  it('[BE-NET-003] a broken sale total is reported (INV-05)', async () => {
    const { sale } = await scenario();
    await db.$executeRawUnsafe(
      `UPDATE sales SET total_amount = total_amount + 5 WHERE id = ${sale.id}`,
    );
    const violations = await findViolations(db);
    expect(violations.some((v) => v.id === 'INV-05')).toBe(true);
    expect(violations.some((v) => v.id === 'INV-08')).toBe(true);
  });

  it('[BE-NET-004] a change to the bystander tenant is reported (INV-13)', async () => {
    const { bystander } = await scenario();
    const before = await snapshotTenant(db, bystander.consumer.id);
    await db.$executeRawUnsafe(
      `UPDATE customers SET name = 'tampered' WHERE consumer_id = ${bystander.consumer.id}`,
    );
    await db.customer.create({
      data: {
        consumer_id: bystander.consumer.id,
        name: 'Leaked',
        phone: '01700000000',
        customer_type: 'regular',
      },
    });
    await expect(
      assertInvariants(db, { consumerId: bystander.consumer.id, before }),
    ).rejects.toThrow(/INV-13/);
  });

  it('[BE-NET-005] a negative or over-reserved batch is reported (INV-02/03)', async () => {
    const { variant } = await scenario();
    // the database CHECK refuses this write; lift it for the self-test and put it back
    await db.$executeRawUnsafe(
      'ALTER TABLE inventory_batches DROP CONSTRAINT inventory_batches_reserved_within_quantity',
    );
    try {
      await db.$executeRawUnsafe(
        `UPDATE inventory_batches SET reserved_quantity = quantity + 1 WHERE variant_id = ${variant.id}`,
      );
      expect((await findViolations(db)).some((v) => v.id === 'INV-03')).toBe(
        true,
      );
      await db.$executeRawUnsafe(
        `UPDATE inventory_batches SET reserved_quantity = 0 WHERE variant_id = ${variant.id}`,
      );
    } finally {
      await db.$executeRawUnsafe(
        'ALTER TABLE inventory_batches ADD CONSTRAINT inventory_batches_reserved_within_quantity CHECK (reserved_quantity >= 0 AND reserved_quantity <= quantity) NOT VALID',
      );
    }
  });

  it('[BE-NET-006] a rewards balance that disagrees with its ledger is reported (INV-11)', async () => {
    const { tenant } = await scenario();
    const customer = await db.customer.create({
      data: {
        consumer_id: tenant.consumer.id,
        name: 'Loyal',
        phone: '01711111111',
        customer_type: 'regular',
      },
    });
    await db.customerRewardsPoints.create({
      data: {
        customer_id: customer.id,
        consumer_id: tenant.consumer.id,
        total_points: 50,
      },
    });
    await db.rewardsPointTransaction.create({
      data: {
        customer_id: customer.id,
        consumer_id: tenant.consumer.id,
        type: 'EARN',
        points: 40,
        balance_before: 0,
        balance_after: 40,
      },
    });
    expect((await findViolations(db)).some((v) => v.id === 'INV-11')).toBe(
      true,
    );
  });

  it('[BE-NET-007] a sale that is both an online order and delivery-later is reported (INV-20)', async () => {
    const { sale } = await scenario();
    // The CHECK constraint would refuse this row, so lift it for the probe only
    await db.$executeRawUnsafe(
      'ALTER TABLE sales DROP CONSTRAINT sales_not_online_and_delivery_later',
    );
    try {
      await db.$executeRawUnsafe(
        `UPDATE sales SET is_online_order = true, is_delivery_later = true WHERE id = ${sale.id}`,
      );
      const violations = (await findViolations(db)).filter(
        (v) => v.id === 'INV-20',
      );
      expect(violations).toHaveLength(1);
      expect(JSON.parse(violations[0].detail)).toMatchObject({
        sale_id: sale.id,
      });
    } finally {
      await db.$executeRawUnsafe(
        `UPDATE sales SET is_online_order = false, is_delivery_later = false WHERE id = ${sale.id}`,
      );
      await db.$executeRawUnsafe(
        'ALTER TABLE sales ADD CONSTRAINT sales_not_online_and_delivery_later CHECK (NOT (is_online_order AND is_delivery_later)) NOT VALID',
      );
    }
    expect((await findViolations(db)).some((v) => v.id === 'INV-20')).toBe(
      false,
    );
  });

  const found = async (id: string) =>
    (await findViolations(db)).filter((v) => v.id === id);
  const makeHeldOrder = (saleId: number, status: string) =>
    db.$executeRawUnsafe(
      `UPDATE sales SET is_online_order = true, stock_mode = 'HOLD_THEN_DEDUCT', stock_state = 'HELD',
         online_order_status = '${status}' WHERE id = ${saleId}`,
    );

  it('[BE-NET-011] a held online order outside the Online branch is reported (INV-21)', async () => {
    const { sale, tenant } = await scenario();
    await makeHeldOrder(sale.id, 'PENDING');
    const [violation, ...rest] = await found('INV-21');
    expect(rest).toEqual([]);
    expect(JSON.parse(violation.detail)).toMatchObject({ sale_id: sale.id });
    await db.branch.update({
      where: { id: tenant.branches[0].id },
      data: { is_online: true },
    });
    expect(await found('INV-21')).toEqual([]);
  });

  it('[BE-NET-012] an online order whose counted spells disagree with its status is reported (INV-22)', async () => {
    const { sale, tenant } = await scenario();
    // Confirmed, but never counted
    await makeHeldOrder(sale.id, 'CONFIRMED');
    expect(await found('INV-22')).toHaveLength(1);
    const confirmed = new Date('2026-03-14T10:00:00Z');
    await db.sale.update({
      where: { id: sale.id },
      data: { confirmed_at: confirmed },
    });
    await db.saleRevenuePeriod.create({
      data: {
        consumer_id: tenant.consumer.id,
        sale_id: sale.id,
        confirmed_at: confirmed,
      },
    });
    expect(await found('INV-22')).toEqual([]);
    // Pending, but still counted
    await db.sale.update({
      where: { id: sale.id },
      data: { online_order_status: 'PENDING' },
    });
    expect(await found('INV-22')).toHaveLength(1);
    // A sale that counts when saved must have no spell at all
    await db.sale.update({
      where: { id: sale.id },
      data: {
        confirmed_at: null,
        stock_mode: 'LEGACY_DEDUCTED',
        stock_state: null,
      },
    });
    expect(await found('INV-22')).toHaveLength(1);
  });

  it('[BE-NET-008] a published product without a category is reported (INV-14W); with a category it is clean', async () => {
    const { tenant } = await scenario();
    const loose = await db.product.create({
      data: { consumer_id: tenant.consumer.id, name: 'Loose product' },
    });
    await db.productWeb.create({
      data: {
        consumer_id: tenant.consumer.id,
        product_id: loose.id,
        slug: 'loose-product',
        is_published: true,
        published_at: new Date(),
      },
    });
    const violations = (await findViolations(db)).filter(
      (v) => v.id === 'INV-14W',
    );
    expect(violations).toHaveLength(1);
    expect(JSON.parse(violations[0].detail)).toMatchObject({
      product_id: loose.id,
    });
    const category = await db.category.create({
      data: { consumer_id: tenant.consumer.id, name: 'Shirts' },
    });
    await db.product.update({
      where: { id: loose.id },
      data: { category_id: category.id },
    });
    expect((await findViolations(db)).some((v) => v.id === 'INV-14W')).toBe(
      false,
    );
  });

  it('[BE-NET-009] a hostname in capitals, or two that differ only by case, is reported (INV-15)', async () => {
    const { tenant, bystander } = await scenario();
    // The CHECK constraint would refuse these rows, so lift it for the probe only
    await db.$executeRawUnsafe(
      'ALTER TABLE store_domains DROP CONSTRAINT store_domains_hostname_lowercase, DROP CONSTRAINT store_domains_hostname_shape',
    );
    try {
      await db.storeDomain.createMany({
        data: [
          {
            consumer_id: tenant.consumer.id,
            hostname: 'Shop.localhost',
            kind: 'CUSTOM',
          },
          {
            consumer_id: bystander.consumer.id,
            hostname: 'shop.localhost',
            kind: 'CUSTOM',
          },
        ],
      });
      const rows = (await findViolations(db)).filter((v) => v.id === 'INV-15');
      expect(rows.map((v) => JSON.parse(v.detail))).toEqual(
        expect.arrayContaining([
          { hostname: 'Shop.localhost' },
          { hostname: 'shop.localhost' },
        ]),
      );
    } finally {
      await db.storeDomain.deleteMany({});
      await db.$executeRawUnsafe(
        'ALTER TABLE store_domains ADD CONSTRAINT store_domains_hostname_lowercase CHECK ("hostname" = lower("hostname")), ADD CONSTRAINT store_domains_hostname_shape CHECK (char_length("hostname") <= 253 AND "hostname" ~ \'^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$\')',
      );
    }
    expect((await findViolations(db)).some((v) => v.id === 'INV-15')).toBe(
      false,
    );
  });

  it('[BE-NET-010] online-store rows that point at another shop’s product, picture, category or sale are reported (INV-16)', async () => {
    const { tenant, bystander, sale } = await scenario();
    const mine = await db.product.create({
      data: { consumer_id: tenant.consumer.id, name: 'Mine' },
    });
    const theirs = await db.product.create({
      data: { consumer_id: bystander.consumer.id, name: 'Theirs' },
    });
    const theirCategory = await db.category.create({
      data: { consumer_id: bystander.consumer.id, name: 'Theirs' },
    });
    const theirMedia = await db.storeMedia.create({
      data: {
        consumer_id: bystander.consumer.id,
        kind: 'PRODUCT',
        cloudinary_public_id: 'consumers/x/p1',
      },
    });
    const other = await db.product.create({
      data: { consumer_id: tenant.consumer.id, name: 'Mine 2' },
    });
    // a clean web row of mine, then each way of pointing at someone else's data
    await db.productWeb.create({
      data: {
        consumer_id: tenant.consumer.id,
        product_id: mine.id,
        slug: 'mine',
        goes_well_with: [theirs.id],
      },
    });
    await db.productWeb.create({
      data: {
        consumer_id: bystander.consumer.id,
        product_id: other.id,
        slug: 'wrong-owner',
      },
    });
    await db.productWebImage.create({
      data: {
        consumer_id: tenant.consumer.id,
        product_id: mine.id,
        media_id: theirMedia.id,
      },
    });
    await db.categoryWeb.create({
      data: {
        consumer_id: tenant.consumer.id,
        category_id: theirCategory.id,
        slug: 'theirs',
      },
    });
    await db.onlineOrderMeta.create({
      data: {
        consumer_id: bystander.consumer.id,
        sale_id: sale.id,
        idempotency_key: 'key-12345678',
      },
    });
    const links = (await findViolations(db))
      .filter((v) => v.id === 'INV-16')
      .map((v) => JSON.parse(v.detail).link)
      .sort();
    expect(links).toEqual([
      'category_web.category',
      'online_order_meta.sale',
      'product_web.goes_well_with',
      'product_web.product',
      'product_web_images.media',
    ]);
  });
});
