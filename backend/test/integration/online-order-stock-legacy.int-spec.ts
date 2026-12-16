import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { SalesService } from '../../src/consumer/sales/services/sales.service';

/**
 * Characterization tests written before Step 5b: what online orders and delivery-later sales do with stock today, in a
 * shop that has no Online branch. These orders are LEGACY_DEDUCTED and must keep behaving exactly like this after 5b
 * (PLAN 27.9 "Migration"); the delivery-later flow is untouched by 5b.
 */
describe('stock of legacy online orders and delivery-later sales (characterization, Step 5b)', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;
  let sales: SalesService;

  beforeAll(async () => {
    boot = await bootDomain();
    sales = boot.get(SalesService);
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
  });
  afterEach(() => w.check());

  const ids = () => [w.tenant.consumer.id, w.tenant.adminUser.id] as const;
  const status = (id: number, next: string) =>
    sales.updateOnlineOrderStatus(
      id,
      { status: next } as any,
      w.tenant.consumer.id,
      w.tenant.adminUser.id,
    );
  const batches = (variantId: number) =>
    db.inventoryBatch.findMany({
      where: { variant_id: variantId },
      orderBy: { created_at: 'asc' },
      select: { quantity: true, reserved_quantity: true },
    });
  const audits = (variantId: number) =>
    db.inventoryAuditLog.findMany({
      where: { variant_id: variantId },
      orderBy: { id: 'asc' },
      select: { event_type: true, quantity_delta: true },
    });
  const twoBatches = () =>
    w.stock({
      price: 100,
      batches: [
        { qty: 2, cost: 40, createdAt: new Date('2026-03-01T10:00:00Z') },
        { qty: 6, cost: 40, createdAt: new Date('2026-03-02T10:00:00Z') },
      ],
    });

  it('[BE-OSTK-001] {SalesService.create} an online order in a shop without an Online branch takes stock out at once, oldest batch first, and is LEGACY_DEDUCTED', async () => {
    const v = await twoBatches();
    const sale = await w.sell([{ variant: v, qty: 4 }], {
      is_online_order: true,
    });
    expect(sale).toMatchObject({
      is_online_order: true,
      online_order_status: 'PENDING',
      stock_mode: 'LEGACY_DEDUCTED',
    });
    expect(await batches(v.id)).toEqual([
      { quantity: 0, reserved_quantity: 0 },
      { quantity: 4, reserved_quantity: 0 },
    ]);
    expect((await audits(v.id)).slice(-2)).toEqual([
      { event_type: 'SALE_OUT', quantity_delta: -2 },
      { event_type: 'SALE_OUT', quantity_delta: -2 },
    ]);
  });

  it('[BE-OSTK-002] {SalesService.updateOnlineOrderStatus} every status change, Cancelled and Returned included, leaves the stock exactly as it was', async () => {
    const v = await twoBatches();
    const sale = await w.sell([{ variant: v, qty: 4 }], {
      is_online_order: true,
    });
    const before = await batches(v.id);
    const auditCount = (await audits(v.id)).length;
    for (const next of [
      'CONFIRMED',
      'PROCESSING',
      'READY',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'RETURNED',
      'PENDING',
    ]) {
      await status(sale.id, next);
      expect(
        (await db.sale.findUniqueOrThrow({ where: { id: sale.id } }))
          .online_order_status,
      ).toBe(next);
      expect(await batches(v.id)).toEqual(before);
    }
    expect(await audits(v.id)).toHaveLength(auditCount);
  });

  it('[BE-OSTK-003] {SalesService.softDelete} {SalesService.restore} deleting a legacy online order puts its units back into each batch and restoring takes them out again', async () => {
    const v = await twoBatches();
    const sale = await w.sell([{ variant: v, qty: 4 }], {
      is_online_order: true,
    });
    await status(sale.id, 'CANCELLED');
    await sales.softDelete(sale.id, ...ids(), { reason: 'x' });
    expect(await batches(v.id)).toEqual([
      { quantity: 2, reserved_quantity: 0 },
      { quantity: 6, reserved_quantity: 0 },
    ]);
    expect(
      await db.inventoryAuditLog.count({
        where: { variant_id: v.id, event_type: 'SALE_DELETE_IN' },
      }),
    ).toBe(2);
    await sales.restore(sale.id, ...ids());
    expect(await batches(v.id)).toEqual([
      { quantity: 0, reserved_quantity: 0 },
      { quantity: 4, reserved_quantity: 0 },
    ]);
  });

  it('[BE-OSTK-004] {SalesService.create} {SalesService.completePendingDelivery} {SalesService.cancelPendingDelivery} delivery-later holds oldest batch first, takes the hold out on delivery and releases it on cancel', async () => {
    const v = await twoBatches();
    const later = await w.sell([{ variant: v, qty: 4 }], {
      is_delivery_later: true,
    });
    expect(later).toMatchObject({
      delivery_status: 'PENDING',
      stock_mode: 'LEGACY_DEDUCTED',
    });
    expect(await batches(v.id)).toEqual([
      { quantity: 2, reserved_quantity: 2 },
      { quantity: 6, reserved_quantity: 2 },
    ]);
    // a hold writes no audit row
    expect(
      (await audits(v.id)).filter((a) => a.event_type === 'SALE_OUT'),
    ).toEqual([]);

    await sales.completePendingDelivery(later.id, ...ids());
    expect(await batches(v.id)).toEqual([
      { quantity: 0, reserved_quantity: 0 },
      { quantity: 4, reserved_quantity: 0 },
    ]);
    expect(
      (await audits(v.id)).filter((a) => a.event_type === 'SALE_OUT'),
    ).toEqual([
      { event_type: 'SALE_OUT', quantity_delta: -2 },
      { event_type: 'SALE_OUT', quantity_delta: -2 },
    ]);

    const second = await w.sell([{ variant: v, qty: 3 }], {
      is_delivery_later: true,
    });
    expect(await batches(v.id)).toEqual([
      { quantity: 0, reserved_quantity: 0 },
      { quantity: 4, reserved_quantity: 3 },
    ]);
    await sales.cancelPendingDelivery(second.id, w.tenant.consumer.id);
    expect(await batches(v.id)).toEqual([
      { quantity: 0, reserved_quantity: 0 },
      { quantity: 4, reserved_quantity: 0 },
    ]);
  });
});
