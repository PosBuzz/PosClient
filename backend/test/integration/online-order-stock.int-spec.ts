import { BadRequestException } from '@nestjs/common';
import { getPrisma, disconnect } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import {
  OnlineOrderStockService,
  OnlineStockShortError,
} from '../../src/consumer/sales/online-order-stock.service';

/**
 * Step 5b (PLAN 27.9, D-089): a hold-then-deduct online order keeps its stock held from Pending to Ready, takes it out at
 * Out for delivery, and gives it back when cancelled, returned, moved back or deleted. The shop under test has an Online
 * branch (its first branch), so every online order it creates is HOLD_THEN_DEDUCT.
 */
describe('online order stock lifecycle (hold then deduct)', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;
  let sales: SalesService;
  let stock: OnlineOrderStockService;

  beforeAll(async () => {
    boot = await bootDomain();
    sales = boot.get(SalesService);
    stock = boot.get(OnlineOrderStockService);
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
    await db.branch.update({
      where: { id: w.tenant.branches[0].id },
      data: { is_online: true },
    });
  });
  afterEach(() => w.check());

  const consumerId = () => w.tenant.consumer.id;
  const userId = () => w.tenant.adminUser.id;
  const status = (id: number, next: string, extra: object = {}) =>
    sales.updateOnlineOrderStatus(
      id,
      { status: next, ...extra } as any,
      consumerId(),
      userId(),
    );
  const failure = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: any) => e,
    );
  const rows = (variantId: number) =>
    db.inventoryBatch
      .findMany({
        where: { variant_id: variantId },
        orderBy: { created_at: 'asc' },
        select: { quantity: true, reserved_quantity: true },
      })
      .then((list) => list.map((b) => [b.quantity, b.reserved_quantity]));
  const audits = (variantId: number) =>
    db.inventoryAuditLog
      .findMany({
        where: { variant_id: variantId, event_type: { not: 'PURCHASE_IN' } },
        orderBy: { id: 'asc' },
        select: { event_type: true, quantity_delta: true },
      })
      .then((list) => list.map((a) => [a.event_type, a.quantity_delta]));
  const twoBatches = () =>
    w.stock({
      price: 100,
      batches: [
        { qty: 2, cost: 40, createdAt: new Date('2026-03-01T10:00:00Z') },
        { qty: 6, cost: 40, createdAt: new Date('2026-03-02T10:00:00Z') },
      ],
    });
  const online = async (v: Awaited<ReturnType<typeof twoBatches>>, qty = 4) =>
    w.sell([{ variant: v, qty }], { is_online_order: true });
  const stateOf = (id: number) =>
    db.sale.findUniqueOrThrow({
      where: { id },
      select: { stock_mode: true, stock_state: true, hold_expired_at: true },
    });

  it('[BE-OSTK-010] {SalesService.create} a POS online order in a shop with an Online branch is held, not deducted, oldest batch first', async () => {
    const v = await twoBatches();
    const sale = await online(v);
    expect(sale).toMatchObject({
      online_order_status: 'PENDING',
      stock_mode: 'HOLD_THEN_DEDUCT',
      stock_state: 'HELD',
    });
    expect(await rows(v.id)).toEqual([
      [2, 2],
      [6, 2],
    ]);
    expect(await audits(v.id)).toEqual([]);
    const legs = await db.saleItemBatch.findMany({
      where: { sale_item: { sale_id: sale.id } },
      orderBy: { id: 'asc' },
    });
    expect(legs.map((l) => l.quantity)).toEqual([2, 2]);
  });

  it('[BE-OSTK-011] {SalesService.create} an online order must use the Online branch, and an ordinary sale in the same shop still deducts at once', async () => {
    w = await newWorld(db, boot, { branches: 2 });
    await db.branch.update({
      where: { id: w.tenant.branches[1].id },
      data: { is_online: true },
    });
    const v = await twoBatches();
    const error = await failure(
      w.sell([{ variant: v, qty: 1 }], { is_online_order: true }),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toMatch(/Online branch/);
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    const plain = await w.sell([{ variant: v, qty: 1 }]);
    expect(plain).toMatchObject({
      stock_mode: 'LEGACY_DEDUCTED',
      stock_state: null,
    });
    expect(await rows(v.id)).toEqual([
      [1, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-012] {SalesService.updateOnlineOrderStatus} Pending to Ready keep the hold, Out for delivery takes it out with SALE_OUT per batch, Delivered changes nothing', async () => {
    const v = await twoBatches();
    const sale = await online(v);
    for (const next of ['CONFIRMED', 'PROCESSING', 'READY']) {
      await status(sale.id, next);
      expect(await rows(v.id)).toEqual([
        [2, 2],
        [6, 2],
      ]);
    }
    expect(await audits(v.id)).toEqual([]);
    await status(sale.id, 'OUT_FOR_DELIVERY');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [4, 0],
    ]);
    expect(await audits(v.id)).toEqual([
      ['SALE_OUT', -2],
      ['SALE_OUT', -2],
    ]);
    expect((await stateOf(sale.id)).stock_state).toBe('OUT');
    await status(sale.id, 'DELIVERED');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [4, 0],
    ]);
    expect(await audits(v.id)).toHaveLength(2);
  });

  it('[BE-OSTK-013] {SalesService.updateOnlineOrderStatus} Cancelled before Out for delivery releases the hold; the order can be reopened and holds again', async () => {
    const v = await twoBatches();
    const sale = await online(v);
    await status(sale.id, 'CONFIRMED');
    await status(sale.id, 'CANCELLED');
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    expect(await audits(v.id)).toEqual([]);
    expect((await stateOf(sale.id)).stock_state).toBe('NONE');
    // cancelled twice or moved Cancelled -> Returned moves nothing more
    await status(sale.id, 'RETURNED');
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    await status(sale.id, 'CONFIRMED');
    expect(await rows(v.id)).toEqual([
      [2, 2],
      [6, 2],
    ]);
  });

  it('[BE-OSTK-014] {SalesService.updateOnlineOrderStatus} Cancelled or Returned after Out for delivery restocks the same batches with ONLINE_RESTOCK_IN', async () => {
    const v = await twoBatches();
    const cancelled = await online(v);
    await status(cancelled.id, 'OUT_FOR_DELIVERY');
    await status(cancelled.id, 'CANCELLED');
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    expect((await audits(v.id)).slice(-2)).toEqual([
      ['ONLINE_RESTOCK_IN', 2],
      ['ONLINE_RESTOCK_IN', 2],
    ]);

    const returned = await online(v);
    await status(returned.id, 'DELIVERED');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [4, 0],
    ]);
    await status(returned.id, 'RETURNED');
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-015] {SalesService.updateOnlineOrderStatus} moving back from Out for delivery to Ready turns the deduction into a hold, audited, and forward again takes it out', async () => {
    const v = await twoBatches();
    const sale = await online(v);
    await status(sale.id, 'OUT_FOR_DELIVERY');
    await status(sale.id, 'READY');
    expect(await rows(v.id)).toEqual([
      [2, 2],
      [6, 2],
    ]);
    expect((await audits(v.id)).slice(-2)).toEqual([
      ['ONLINE_RESTOCK_IN', 2],
      ['ONLINE_RESTOCK_IN', 2],
    ]);
    expect((await stateOf(sale.id)).stock_state).toBe('HELD');
    await status(sale.id, 'OUT_FOR_DELIVERY');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [4, 0],
    ]);
  });

  it('[BE-OSTK-016] {SalesService.softDelete} {SalesService.restore} deleting a held order releases the hold, a dispatched one restocks, and restoring re-applies the status', async () => {
    const v = await twoBatches();
    const held = await online(v, 3);
    await sales.softDelete(held.id, consumerId(), userId(), { reason: 'x' });
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    expect((await stateOf(held.id)).stock_state).toBe('NONE');
    await sales.restore(held.id, consumerId(), userId());
    expect(await rows(v.id)).toEqual([
      [2, 2],
      [6, 1],
    ]);
    await sales.softDelete(held.id, consumerId(), userId(), { reason: 'x' });

    const out = await online(v, 3);
    await status(out.id, 'OUT_FOR_DELIVERY');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [5, 0],
    ]);
    await sales.softDelete(out.id, consumerId(), userId(), { reason: 'x' });
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
    expect(
      await db.inventoryAuditLog.count({
        where: { variant_id: v.id, event_type: 'SALE_DELETE_IN' },
      }),
    ).toBe(2);
    await sales.restore(out.id, consumerId(), userId());
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [5, 0],
    ]);

    // a cancelled order stays cancelled when restored
    const cancelled = await online(v, 2);
    await status(cancelled.id, 'CANCELLED');
    await sales.softDelete(cancelled.id, consumerId(), userId(), {
      reason: 'x',
    });
    await sales.restore(cancelled.id, consumerId(), userId());
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [5, 0],
    ]);
    expect((await stateOf(cancelled.id)).stock_state).toBe('NONE');
  });

  it('[BE-OSTK-017] {SalesService.restore} {SalesService.updateOnlineOrderStatus} a move that needs stock the shelf no longer has fails with a plain error and changes nothing', async () => {
    const v = await twoBatches();
    const sale = await online(v, 4);
    await status(sale.id, 'CANCELLED');
    // someone sells the freed stock at the counter
    await w.sell([{ variant: v, qty: 8 }]);
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [0, 0],
    ]);
    const error = await failure(status(sale.id, 'CONFIRMED'));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toMatch(/Not enough stock left in the Online branch/);
    expect((await stateOf(sale.id)).stock_state).toBe('NONE');
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: sale.id } }))
        .online_order_status,
    ).toBe('CANCELLED');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it('[BE-OSTK-018] {SalesService.updateOnlineOrderStatus} two simultaneous Out for delivery requests take the stock out once', async () => {
    const v = await twoBatches();
    const sale = await online(v);
    await Promise.allSettled([
      status(sale.id, 'OUT_FOR_DELIVERY'),
      status(sale.id, 'OUT_FOR_DELIVERY'),
    ]);
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [4, 0],
    ]);
    expect(await audits(v.id)).toEqual([
      ['SALE_OUT', -2],
      ['SALE_OUT', -2],
    ]);
  });

  it('[BE-OSTK-019] {ReturnService.create} a held order cannot be returned; a dispatched one can, and cancelling it afterwards is refused so stock is not put back twice', async () => {
    const returns = boot.get(ReturnService);
    const v = await twoBatches();
    const sale = await online(v, 3);
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    const batch = await db.inventoryBatch.findFirstOrThrow({
      where: { variant_id: v.id },
      orderBy: { created_at: 'asc' },
    });
    const make = () =>
      returns.create(consumerId(), userId(), {
        original_sale_id: sale.id,
        branch_id: w.tenant.branches[0].id,
        items: [
          {
            sale_item_id: item.id,
            variant_id: v.id,
            batch_id: batch.id,
            quantity: 1,
          },
        ],
        payments: [{ payment_method: 'CASH', amount: 100 }],
      });
    const held = await failure(make());
    expect(held).toBeInstanceOf(BadRequestException);
    expect(held.message).toBe(
      "This order hasn't left the shop yet. Cancel it instead of returning it.",
    );
    await status(sale.id, 'OUT_FOR_DELIVERY');
    await make();
    const refused = await failure(status(sale.id, 'CANCELLED'));
    expect(refused).toBeInstanceOf(BadRequestException);
    expect(refused.message).toMatch(/returns against it/);
    expect((await stateOf(sale.id)).stock_state).toBe('OUT');
  });

  it('[BE-OSTK-020] {OnlineOrderStockService.placeOnlineOrder} {OnlineOrderStockService.changeStatus} the public-order helper creates the sale, lines, allocations and hold in the caller transaction, and a short line leaves nothing behind', async () => {
    const v = await w.stock({
      price: 100,
      batches: [
        {
          qty: 5,
          cost: 40,
          createdAt: new Date('2026-01-01T10:00:00Z'),
        },
        { qty: 3, cost: 40, createdAt: new Date('2026-02-01T10:00:00Z') },
      ],
    });
    // the oldest batch is expired: it must be skipped
    const [oldest] = await db.inventoryBatch.findMany({
      where: { variant_id: v.id },
      orderBy: { created_at: 'asc' },
    });
    await db.inventoryBatch.update({
      where: { id: oldest.id },
      data: { expiry_date: new Date('2020-01-01T00:00:00Z') },
    });
    const place = (qty: number, key: string) =>
      db.$transaction((tx) =>
        stock.placeOnlineOrder(tx, {
          consumerId: consumerId(),
          sale: {
            sale_number: `W-${key}`,
            subtotal: 100 * qty,
            total_amount: 100 * qty,
            payment_status: 'due',
            customer_name: 'Web buyer',
          },
          items: [
            {
              variant_id: v.id,
              quantity: qty,
              unit_price: 100,
              line_total: 100 * qty,
            },
          ],
          meta: { idempotency_key: `idem-${key}-00000000` },
        }),
      );
    const sale = await place(2, 'k1');
    expect(sale).toMatchObject({
      branch_id: w.tenant.branches[0].id,
      is_online_order: true,
      online_order_status: 'PENDING',
      stock_mode: 'HOLD_THEN_DEDUCT',
      stock_state: 'HELD',
      user_id: null,
    });
    expect(await rows(v.id)).toEqual([
      [5, 0],
      [3, 2],
    ]);
    expect(
      await db.onlineOrderMeta.count({ where: { sale_id: sale.id } }),
    ).toBe(1);

    const salesBefore = await db.sale.count();
    const short = await failure(place(2, 'k2'));
    expect(short).toBeInstanceOf(OnlineStockShortError);
    expect(short.variant_id).toBe(v.id);
    expect(short.message).toMatch(/Available: 1, Requested: 2/);
    expect(await db.sale.count()).toBe(salesBefore);
    expect(await db.onlineOrderMeta.count()).toBe(1);
    expect(await rows(v.id)).toEqual([
      [5, 0],
      [3, 2],
    ]);

    // payment failed: the helper cancels the order and the hold goes back
    await db.$transaction((tx) =>
      stock.changeStatus(tx, consumerId(), sale.id, null, 'CANCELLED'),
    );
    expect(await rows(v.id)).toEqual([
      [5, 0],
      [3, 0],
    ]);
  });

  it('[BE-OSTK-021] {OnlineOrderStockService.placeOnlineOrder} {OnlineOrderStockService.getOnlineBranch} a shop without an Online branch is refused', async () => {
    await db.branch.update({
      where: { id: w.tenant.branches[0].id },
      data: { is_online: false },
    });
    const v = await twoBatches();
    expect(await stock.getOnlineBranch(db, consumerId())).toBeNull();
    const error = await failure(
      db.$transaction((tx) =>
        stock.placeOnlineOrder(tx, {
          consumerId: consumerId(),
          sale: { sale_number: 'W-1', subtotal: 100, total_amount: 100 },
          items: [
            {
              variant_id: v.id,
              quantity: 1,
              unit_price: 100,
              line_total: 100,
            },
          ],
        }),
      ),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe('This shop has no Online branch.');
  });

  describe('hold expiry', () => {
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    const age = (id: number, hours: number) =>
      db.sale.update({ where: { id }, data: { created_at: ago(hours) } });

    it('[BE-OSTK-030] {OnlineOrderStockService.releaseExpiredHolds} a Pending order older than 48 hours loses its hold and is marked Hold expired; younger, confirmed and legacy orders are left alone', async () => {
      const v = await twoBatches();
      const old = await online(v, 1);
      const young = await online(v, 1);
      const confirmed = await online(v, 1);
      await status(confirmed.id, 'CONFIRMED');
      await age(old.id, 49);
      await age(young.id, 47);
      await age(confirmed.id, 100);
      expect(await rows(v.id)).toEqual([
        [2, 2],
        [6, 1],
      ]);
      expect(await stock.releaseExpiredHolds()).toEqual({
        released: 1,
        failed: 0,
      });
      expect(await rows(v.id)).toEqual([
        [2, 1],
        [6, 1],
      ]);
      const after = await stateOf(old.id);
      expect(after.stock_state).toBe('NONE');
      expect(after.hold_expired_at).toBeInstanceOf(Date);
      expect((await stateOf(young.id)).stock_state).toBe('HELD');
      expect((await stateOf(confirmed.id)).stock_state).toBe('HELD');
      // running again changes nothing
      expect(await stock.releaseExpiredHolds()).toEqual({
        released: 0,
        failed: 0,
      });
    });

    it('[BE-OSTK-031] {OnlineOrderStockService.releaseExpiredHolds} {OnlineOrderStockService.holdExpiryHours} the shop setting decides the limit, per shop', async () => {
      const v = await twoBatches();
      const sale = await online(v, 1);
      await age(sale.id, 10);
      expect(await stock.holdExpiryHours(db, consumerId())).toBe(48);
      await db.storeDeliverySetting.upsert({
        where: { consumer_id: consumerId() },
        update: { hold_expiry_hours: 6 },
        create: { consumer_id: consumerId(), hold_expiry_hours: 6 },
      });
      expect(await stock.holdExpiryHours(db, consumerId())).toBe(6);
      expect((await stock.releaseExpiredHolds()).released).toBe(1);
      await expect(
        db.storeDeliverySetting.update({
          where: { consumer_id: consumerId() },
          data: { hold_expiry_hours: 0 },
        }),
      ).rejects.toThrow();
    });

    it('[BE-OSTK-032] {SalesService.updateOnlineOrderStatus} a Hold expired order can still be confirmed when stock allows, and stays unheld when edited while Pending', async () => {
      const v = await twoBatches();
      const sale = await online(v, 2);
      await age(sale.id, 60);
      await stock.releaseExpiredHolds();
      // an edit that keeps it Pending does not bring the hold back
      await status(sale.id, 'PENDING');
      expect(await rows(v.id)).toEqual([
        [2, 0],
        [6, 0],
      ]);
      await status(sale.id, 'CONFIRMED');
      expect(await rows(v.id)).toEqual([
        [2, 2],
        [6, 0],
      ]);
      expect(await stateOf(sale.id)).toMatchObject({
        stock_state: 'HELD',
        hold_expired_at: null,
      });
    });

    it('[BE-OSTK-033] {SalesService.updateOnlineOrderStatus} confirming a Hold expired order after its stock was sold elsewhere fails plainly and it stays expired', async () => {
      const v = await twoBatches();
      const sale = await online(v, 6);
      await age(sale.id, 60);
      await stock.releaseExpiredHolds();
      await w.sell([{ variant: v, qty: 5 }]);
      const error = await failure(status(sale.id, 'CONFIRMED'));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toMatch(/Not enough stock left/);
      expect(await stateOf(sale.id)).toMatchObject({ stock_state: 'NONE' });
      expect((await stateOf(sale.id)).hold_expired_at).not.toBeNull();
    });
  });

  describe('invariants and constraints', () => {
    it('[BE-OSTK-040] INV-03 (INV-17) and INV-18 see a reservation nobody holds and an order whose stock is in the wrong place', async () => {
      const v = await twoBatches();
      const sale = await online(v, 2);
      expect((await findViolations(db)).map((x) => x.id)).toEqual([]);

      const [first, second] = await db.inventoryBatch.findMany({
        where: { variant_id: v.id },
        orderBy: { created_at: 'asc' },
      });
      await db.inventoryBatch.update({
        where: { id: second.id },
        data: { reserved_quantity: { increment: 1 } },
      });
      expect((await findViolations(db)).map((x) => x.id)).toEqual(['INV-18']);
      await db.inventoryBatch.update({
        where: { id: second.id },
        data: { reserved_quantity: { decrement: 1 } },
      });

      // the order claims to be out although its status says it is held
      await db.sale.update({
        where: { id: sale.id },
        data: { stock_state: 'OUT' },
      });
      const found = (await findViolations(db)).map((x) => x.id);
      expect(found).toContain('INV-18');
      await db.sale.update({
        where: { id: sale.id },
        data: { stock_state: 'HELD' },
      });

      // INV-03 (PLAN INV-17): with the CHECK lifted, reserved above quantity is reported
      await db.$executeRawUnsafe(
        'ALTER TABLE inventory_batches DROP CONSTRAINT inventory_batches_reserved_within_quantity',
      );
      try {
        await db.$executeRawUnsafe(
          `UPDATE inventory_batches SET reserved_quantity = quantity + 1 WHERE id = ${first.id}`,
        );
        expect((await findViolations(db)).map((x) => x.id)).toContain('INV-03');
        await db.$executeRawUnsafe(
          `UPDATE inventory_batches SET reserved_quantity = 2 WHERE id = ${first.id}`,
        );
      } finally {
        await db.$executeRawUnsafe(
          'ALTER TABLE inventory_batches ADD CONSTRAINT inventory_batches_reserved_within_quantity CHECK (reserved_quantity >= 0 AND reserved_quantity <= quantity) NOT VALID',
        );
      }
      expect(await findViolations(db)).toEqual([]);
    });

    it('[BE-OSTK-041] the database refuses a batch that reserves more than it holds, a legacy sale with a stock state, a held sale without one and an expired hold on a legacy sale', async () => {
      const v = await twoBatches();
      const legacy = await w.sell([{ variant: v, qty: 1 }]);
      const batch = await db.inventoryBatch.findFirstOrThrow({
        where: { variant_id: v.id },
      });
      const sql = (text: string) =>
        failure(db.$executeRawUnsafe(text)).then((e) => String(e?.message));
      expect(
        await sql(
          `UPDATE inventory_batches SET reserved_quantity = quantity + 1 WHERE id = ${batch.id}`,
        ),
      ).toContain('inventory_batches_reserved_within_quantity');
      expect(
        await sql(
          `UPDATE sales SET stock_state = 'HELD' WHERE id = ${legacy.id}`,
        ),
      ).toContain('sales_stock_state_matches_mode');
      expect(
        await sql(
          `UPDATE sales SET hold_expired_at = now() WHERE id = ${legacy.id}`,
        ),
      ).toContain('sales_hold_expired_only_held_mode');
      const held = await online(v, 1);
      expect(
        await sql(`UPDATE sales SET stock_state = NULL WHERE id = ${held.id}`),
      ).toContain('sales_stock_state_matches_mode');
    });
  });
});
