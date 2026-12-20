import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as fc from 'fast-check';
import { getPrisma, disconnect } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { Boot, Stocked, World, bootDomain, newWorld } from '../helpers/domain';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { OutboxService } from '../../src/outbox/outbox.service';
import { OnlineOrderStockService } from '../../src/consumer/sales/online-order-stock.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { asQty } from '../../src/common/utils/quantity';

/**
 * Step 5b (PLAN 27.9, D-089): the rules around the online order stock lifecycle that are easy to break: every status
 * change including the back-steps, random sequences, concurrency, bad input, the database session time zone, and the
 * guards on Returns. The shop under test has an Online branch (its first branch).
 */
describe('online order stock rules', () => {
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

  const STATUSES = [
    'PENDING',
    'CONFIRMED',
    'PROCESSING',
    'READY',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
    'RETURNED',
  ] as const;
  type Status = (typeof STATUSES)[number];
  /** Written out on purpose, not taken from the code under test */
  const placeOf: Record<Status, 'HELD' | 'OUT' | 'NONE'> = {
    PENDING: 'HELD',
    CONFIRMED: 'HELD',
    PROCESSING: 'HELD',
    READY: 'HELD',
    OUT_FOR_DELIVERY: 'OUT',
    DELIVERED: 'OUT',
    CANCELLED: 'NONE',
    RETURNED: 'NONE',
  };

  const consumerId = () => w.tenant.consumer.id;
  const userId = () => w.tenant.adminUser.id;
  const status = (id: number, next: string) =>
    sales.updateOnlineOrderStatus(
      id,
      { status: next } as any,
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
      .then((list) =>
        list.map((b) => [asQty(b.quantity), asQty(b.reserved_quantity)]),
      );
  const twoBatches = (first = 2, second = 6) =>
    w.stock({
      price: 100,
      batches: [
        {
          qty: first,
          cost: 40,
          createdAt: new Date('2026-03-01T10:00:00Z'),
        },
        {
          qty: second,
          cost: 40,
          createdAt: new Date('2026-03-02T10:00:00Z'),
        },
      ],
    });
  const online = (
    v: Stocked,
    qty = 4,
    extra: object = {},
    pay: null | 'full' = 'full',
  ) => w.sell([{ variant: v, qty }], { is_online_order: true, ...extra }, pay);
  /** Unpaid, like a cash-on-delivery order: a test that ages it can still delete it */
  const unpaid = (v: Stocked, qty: number) => online(v, qty, {}, null);
  const stateOf = (id: number) =>
    db.sale.findUniqueOrThrow({
      where: { id },
      select: {
        online_order_status: true,
        stock_mode: true,
        stock_state: true,
        hold_expired_at: true,
      },
    });
  const place = (
    variantId: number,
    quantity: unknown,
    key = `W-${Math.random().toString(36).slice(2, 10)}`,
    client: PrismaClient = db,
  ) =>
    client.$transaction((tx) =>
      stock.placeOnlineOrder(tx, {
        consumerId: consumerId(),
        sale: {
          sale_number: key,
          subtotal: 100,
          total_amount: 100,
          payment_status: 'due',
        },
        items: [
          {
            variant_id: variantId,
            quantity: quantity as number,
            unit_price: 100,
            line_total: 100,
          },
        ],
      }),
    );
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  const age = (id: number, hours: number) =>
    db.sale.update({ where: { id }, data: { created_at: ago(hours) } });

  it.each([
    ['zero', 0],
    ['negative', -2],
    ['fractional', 1.5],
    ['text', '2'],
    ['missing', undefined],
    ['not a number', Number.NaN],
  ])(
    '[BE-OSTK-060] {OnlineOrderStockService.placeOnlineOrder} a %s quantity is a readable 400 and nothing is saved or held',
    async (_name, quantity) => {
      const v = await twoBatches();
      const before = await db.sale.count();
      const error = await failure(place(v.id, quantity));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getStatus()).toBe(400);
      expect(error.message).toBe(
        `The quantity for product variant ${v.id} must be a whole number of 1 or more.`,
      );
      expect(await db.sale.count()).toBe(before);
      expect(await rows(v.id)).toEqual([
        [2, 0],
        [6, 0],
      ]);
    },
  );

  it('[BE-OSTK-061] {OnlineOrderStockService.releaseExpiredHolds} the age of a hold does not depend on the time zone of the database session', async () => {
    const v = await twoBatches();
    for (const zone of ['Asia/Dhaka', 'America/New_York', 'UTC']) {
      const url = new URL(process.env.DATABASE_URL!);
      url.searchParams.set('options', `-c timezone=${zone}`);
      const zoned = new PrismaClient({
        // Postgres reads "+" literally, so the space must be %20
        datasourceUrl: url.toString().replace(/\+/g, '%20'),
      });
      try {
        const [session] = await zoned.$queryRaw<
          { zone: string }[]
        >`SELECT current_setting('TimeZone') AS zone`;
        expect(session.zone).toBe(zone);
        const job = new OnlineOrderStockService(
          zoned as unknown as PrismaService,
          boot.get(OutboxService),
        );
        const young = await online(v, 1);
        const old = await online(v, 1);
        await age(young.id, 47);
        await age(old.id, 49);
        expect(await job.releaseExpiredHolds()).toEqual({
          released: 1,
          failed: 0,
        });
        expect((await stateOf(young.id)).stock_state).toBe('HELD');
        expect((await stateOf(old.id)).stock_state).toBe('NONE');
        await status(young.id, 'CANCELLED');
        await status(old.id, 'CANCELLED');
      } finally {
        await zoned.$disconnect();
      }
    }
  });

  it('[BE-OSTK-062] {ReturnService.create} a return that races the cancellation of the same order is refused, so the units are put back once', async () => {
    const returns = boot.get(ReturnService);
    const v = await twoBatches();
    const sale = await online(v, 2);
    await status(sale.id, 'OUT_FOR_DELIVERY');
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: sale.id },
    });

    let cancelled!: () => void;
    let commit!: () => void;
    const didCancel = new Promise<void>((resolve) => (cancelled = resolve));
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    const cancel = db.$transaction(
      async (tx) => {
        await stock.changeStatus(
          tx,
          consumerId(),
          sale.id,
          userId(),
          'CANCELLED',
        );
        cancelled();
        await mayCommit;
      },
      { timeout: 20_000 },
    );
    await didCancel;
    // the return still reads the order as out: the cancellation is not committed yet
    const returning = failure(
      returns.create(consumerId(), userId(), {
        original_sale_id: sale.id,
        branch_id: w.tenant.branches[0].id,
        items: [
          {
            sale_item_id: item.id,
            variant_id: v.id,
            batch_id: item.batch_id,
            quantity: 1,
          },
        ],
        payments: [{ payment_method: 'CASH', amount: 100 }],
      } as any),
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    commit();
    await cancel;
    const error = await returning;
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(
      'This order is cancelled or its stock is already back on the shelf, so it cannot be returned again.',
    );
    expect(await db.return.count()).toBe(0);
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-063] {SalesService.updateOnlineOrderStatus} a released order cannot hold or take an expired batch again, but a deleted one still restores as it was', async () => {
    const v = await twoBatches();
    const sale = await online(v, 2);
    await status(sale.id, 'CANCELLED');
    const [oldest] = await db.inventoryBatch.findMany({
      where: { variant_id: v.id },
      orderBy: { created_at: 'asc' },
    });
    await db.inventoryBatch.update({
      where: { id: oldest.id },
      data: { expiry_date: new Date('2020-01-01T00:00:00Z') },
    });
    for (const next of ['CONFIRMED', 'OUT_FOR_DELIVERY']) {
      const error = await failure(status(sale.id, next));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(
        `A batch set aside for order ${sale.sale_number} has expired. Place a new order for this customer.`,
      );
    }
    expect(await stateOf(sale.id)).toMatchObject({
      online_order_status: 'CANCELLED',
      stock_state: 'NONE',
    });
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-064] {SalesService.create} a quotation marked as an online order needs no Online branch and holds nothing', async () => {
    w = await newWorld(db, boot, { branches: 2 });
    await db.branch.update({
      where: { id: w.tenant.branches[1].id },
      data: { is_online: true },
    });
    const v = await twoBatches();
    const quotation = await w.sell(
      [{ variant: v, qty: 3 }],
      { is_online_order: true, sale_type: 'quotation' as any },
      null,
    );
    expect(quotation).toMatchObject({
      stock_mode: 'LEGACY_DEDUCTED',
      stock_state: null,
    });
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-065] {SalesService.create} an order placed with a later status puts the stock where that status says', async () => {
    const v = await twoBatches(10, 10);
    const out = await online(v, 3, { online_order_status: 'OUT_FOR_DELIVERY' });
    expect((await stateOf(out.id)).stock_state).toBe('OUT');
    expect(await rows(v.id)).toEqual([
      [7, 0],
      [10, 0],
    ]);
    const confirmed = await online(v, 1, { online_order_status: 'CONFIRMED' });
    expect((await stateOf(confirmed.id)).stock_state).toBe('HELD');
    const cancelled = await online(v, 2, { online_order_status: 'CANCELLED' });
    expect((await stateOf(cancelled.id)).stock_state).toBe('NONE');
    expect(await rows(v.id)).toEqual([
      [7, 1],
      [10, 0],
    ]);
  });

  it('[BE-OSTK-066] {SalesService.updateOnlineOrderStatus} every status can follow every other, back-steps included, and the stock is where the new status says', async () => {
    const v = await twoBatches(2, 6);
    const baseline = [
      [2, 0],
      [6, 0],
    ];
    const expected = {
      HELD: [
        [2, 2],
        [6, 1],
      ],
      OUT: [
        [0, 0],
        [5, 0],
      ],
      NONE: baseline,
    };
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const sale = await online(v, 3);
        await status(sale.id, from);
        await status(sale.id, to);
        expect([from, to, await rows(v.id)]).toEqual([
          from,
          to,
          expected[placeOf[to]],
        ]);
        expect((await stateOf(sale.id)).stock_state).toBe(placeOf[to]);
        expect(await findViolations(db)).toEqual([]);
        await sales.softDelete(sale.id, consumerId(), userId(), {
          reason: 'next case',
        });
        expect(await rows(v.id)).toEqual(baseline);
      }
    }
  }, 120_000);

  it('[BE-OSTK-067] {SalesService.updateOnlineOrderStatus} {OnlineOrderStockService.releaseExpiredHolds} random status changes, deletes, restores, expiries and counter sales never leave a batch negative or the books wrong', async () => {
    const index = fc.nat(1);
    const op = fc.oneof(
      {
        weight: 6,
        arbitrary: fc.record({
          kind: fc.constant('status' as const),
          order: index,
          to: fc.constantFrom(...STATUSES),
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          kind: fc.constantFrom('delete' as const, 'restore' as const),
          order: index,
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          kind: fc.constant('expire' as const),
          order: index,
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          kind: fc.constant('counter' as const),
          qty: fc.integer({ min: 1, max: 4 }),
        }),
      },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(op, { minLength: 4, maxLength: 12 }),
        async (ops) => {
          const v = await twoBatches(3, 4);
          const orders = [await unpaid(v, 3), await unpaid(v, 2)];
          for (const step of ops) {
            const run = async () => {
              if (step.kind === 'counter') {
                await w.sell([{ variant: v, qty: step.qty }]);
                return;
              }
              const id = orders[step.order].id;
              if (step.kind === 'status') await status(id, step.to);
              else if (step.kind === 'delete') {
                await sales.softDelete(id, consumerId(), userId(), {
                  reason: 'random',
                });
              } else if (step.kind === 'restore') {
                await sales.restore(id, consumerId(), userId());
              } else {
                await age(id, 60);
                await stock.releaseExpiredHolds();
              }
            };
            const before = await rows(v.id);
            const error = await failure(run());
            if (error) {
              // only a plain refusal, and it changes nothing
              expect([400, 404]).toContain(error.getStatus?.());
              expect(await rows(v.id)).toEqual(before);
            }
            for (const [quantity, reserved] of await rows(v.id)) {
              expect(reserved).toBeGreaterThanOrEqual(0);
              expect(quantity).toBeGreaterThanOrEqual(reserved);
            }
            expect(await findViolations(db)).toEqual([]);
          }
        },
      ),
      { numRuns: 25, seed: 5089 },
    );
  }, 240_000);

  it('[BE-OSTK-068] {OnlineOrderStockService.placeOnlineOrder} {SalesService.create} web orders and counter sales that race for the last units never oversell', async () => {
    for (let round = 0; round < 5; round++) {
      const v = await twoBatches(1, 2);
      const results = await Promise.allSettled([
        place(v.id, 2),
        place(v.id, 2),
        w.sell([{ variant: v, qty: 2 }]),
        online(v, 2),
      ]);
      const won = results.filter((r) => r.status === 'fulfilled').length;
      expect(won).toBeLessThanOrEqual(1);
      const batches = await rows(v.id);
      for (const [quantity, reserved] of batches) {
        expect(reserved).toBeGreaterThanOrEqual(0);
        expect(quantity).toBeGreaterThanOrEqual(reserved);
      }
      const free = batches.reduce((sum, [q, r]) => sum + q - r, 0);
      expect(free).toBe(3 - 2 * won);
      expect(await findViolations(db)).toEqual([]);
    }
  });

  it('[BE-OSTK-069] {OnlineOrderStockService.releaseExpiredHolds} {SalesService.updateOnlineOrderStatus} the expiry job racing a confirmation leaves the order held or expired, never half of each', async () => {
    const v = await twoBatches();
    for (let round = 0; round < 5; round++) {
      const sale = await online(v, 2);
      await age(sale.id, 60);
      await Promise.all([
        stock.releaseExpiredHolds(),
        status(sale.id, 'CONFIRMED'),
      ]);
      expect(await stateOf(sale.id)).toMatchObject({
        online_order_status: 'CONFIRMED',
        stock_state: 'HELD',
        hold_expired_at: null,
      });
      expect(await findViolations(db)).toEqual([]);
      await status(sale.id, 'CANCELLED');
    }
  });

  it('[BE-OSTK-070] {SalesService.restore} a held order whose stock was sold meanwhile cannot be restored; an expired or cancelled one restores holding nothing', async () => {
    const v = await twoBatches();
    const held = await online(v, 6);
    await sales.softDelete(held.id, consumerId(), userId(), { reason: 'x' });
    const counter = await w.sell([{ variant: v, qty: 5 }]);
    const error = await failure(sales.restore(held.id, consumerId(), userId()));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(
      'Cannot restore this sale: the stock it consumed is no longer available in the original batch(es).',
    );
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [3, 0],
    ]);
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: held.id } })).deleted_at,
    ).not.toBeNull();

    await sales.softDelete(counter.id, consumerId(), userId(), { reason: 'x' });
    const expired = await unpaid(v, 2);
    await age(expired.id, 60);
    await stock.releaseExpiredHolds();
    await sales.softDelete(expired.id, consumerId(), userId(), { reason: 'x' });
    await sales.restore(expired.id, consumerId(), userId());
    expect(await stateOf(expired.id)).toMatchObject({ stock_state: 'NONE' });
    expect(await rows(v.id)).toEqual([
      [2, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-071] {OnlineOrderStockService.changeStatus} a web order with no staff user holds and releases, but cannot be taken out without one', async () => {
    const v = await twoBatches();
    const sale = await place(v.id, 2);
    const error = await failure(
      db.$transaction((tx) =>
        stock.changeStatus(tx, consumerId(), sale.id, null, 'OUT_FOR_DELIVERY'),
      ),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(
      'A staff user is needed to take stock out or put it back.',
    );
    expect(await rows(v.id)).toEqual([
      [2, 2],
      [6, 0],
    ]);
    expect((await stateOf(sale.id)).stock_state).toBe('HELD');
    await status(sale.id, 'OUT_FOR_DELIVERY');
    expect(await rows(v.id)).toEqual([
      [0, 0],
      [6, 0],
    ]);
  });

  it('[BE-OSTK-072] {SalesService.updateOnlineOrderStatus} the audit note names the new status in plain words', async () => {
    const v = await twoBatches();
    const sale = await online(v, 1);
    await status(sale.id, 'OUT_FOR_DELIVERY');
    await status(sale.id, 'CANCELLED');
    const notes = await db.inventoryAuditLog.findMany({
      where: { variant_id: v.id, event_type: { not: 'PURCHASE_IN' } },
      orderBy: { id: 'asc' },
      select: { notes: true },
    });
    expect(notes.map((n) => n.notes)).toEqual([
      `Online order #${sale.sale_number} went out for delivery (status changed to Out for delivery) - Qty: 1`,
      `Online order #${sale.sale_number} stock put back (status changed to Cancelled) - Qty: 1`,
    ]);
  });
});
