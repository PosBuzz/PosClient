import { BadRequestException, ConflictException } from '@nestjs/common';
import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { InventoryBatchService } from '../../src/consumer/inventory/services/inventory-batch.service';
import { InventoryAdjustmentService } from '../../src/consumer/inventory/services/inventory-adjustment.service';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { UnitService } from '../../src/consumer/unit/services/unit.service';

describe('decimal quantities (1.5 kg)', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;
  let batches: InventoryBatchService;
  let adjustments: InventoryAdjustmentService;
  let returns: ReturnService;
  let units: UnitService;

  beforeAll(async () => {
    boot = await bootDomain();
    batches = boot.get(InventoryBatchService);
    adjustments = boot.get(InventoryAdjustmentService);
    returns = boot.get(ReturnService);
    units = boot.get(UnitService);
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
  });
  afterEach(() => w.check());

  const cid = () => w.tenant.consumer.id;
  const uid = () => w.tenant.adminUser.id;
  const failure = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: any) => e,
    );
  const rice = (batchesOf: { qty: number; cost: number; createdAt?: Date }[]) =>
    w.stock({ price: 80, allowDecimals: true, batches: batchesOf });
  const stored = (id: number) =>
    db.inventoryBatch.findUniqueOrThrow({ where: { id } });

  it('[BE-DEC-001] {SalesService.create} (happy-path) 1.5 kg of a unit that allows decimals is sold, priced and taken from stock exactly', async () => {
    const v = await rice([{ qty: 10.5, cost: 40 }]);
    const sale = await w.sell([{ variant: v, qty: 1.5 }]);
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    expect(Number(item.quantity)).toBe(1.5);
    expect(Number(item.line_total)).toBe(120);
    expect(Number((await stored(v.batches[0].id)).quantity)).toBe(9);
    const audit = await db.inventoryAuditLog.findFirstOrThrow({
      where: { batch_id: v.batches[0].id, event_type: 'SALE_OUT' },
    });
    expect(Number(audit.quantity_delta)).toBe(-1.5);
    expect(Number(audit.quantity_after)).toBe(9);
  });

  it('[BE-DEC-002] {SalesService.create} (failure) a unit that does not allow decimals refuses 1.5 in words and sells nothing', async () => {
    const v = await w.stock({ price: 80, batches: [{ qty: 10, cost: 40 }] });
    const error = await failure(w.sell([{ variant: v, qty: 1.5 }]));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(
      `Product variant ${v.id} is sold in whole numbers. Turn on "Allow decimals" for its unit to use quantities like 1.5.`,
    );
    expect(await db.sale.count({ where: { consumer_id: cid() } })).toBe(0);
    expect(Number((await stored(v.batches[0].id)).quantity)).toBe(10);
  });

  it('[BE-DEC-003] {SalesService.create} (happy-path) a line larger than the oldest batch continues into the next one with fractions, without float noise', async () => {
    const v = await rice([
      { qty: 1.1, cost: 40, createdAt: new Date('2026-03-01T10:00:00Z') },
      { qty: 2, cost: 40, createdAt: new Date('2026-03-02T10:00:00Z') },
    ]);
    const sale = await w.sell([{ variant: v, qty: 2.3 }]);
    const legs = await db.saleItemBatch.findMany({
      where: { sale_item: { sale_id: sale.id } },
      orderBy: { id: 'asc' },
    });
    expect(legs.map((leg) => Number(leg.quantity))).toEqual([1.1, 1.2]);
    const [first, second] = await db.inventoryBatch.findMany({
      where: { variant_id: v.id },
      orderBy: { created_at: 'asc' },
    });
    expect(Number(first.quantity)).toBe(0);
    expect(Number(second.quantity)).toBe(0.8);
  });

  it('[BE-DEC-004] {SalesService.create} (failure) selling more than is on the shelf by a fraction is refused', async () => {
    const v = await rice([{ qty: 1.25, cost: 40 }]);
    const error = await failure(w.sell([{ variant: v, qty: 1.251 }]));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toMatch(/Insufficient stock/);
    expect(Number((await stored(v.batches[0].id)).quantity)).toBe(1.25);
  });

  it('[BE-DEC-005] {ReturnService.create} (happy-path) part of a fractional line goes back to its batch, and more than was sold is refused', async () => {
    const v = await rice([{ qty: 10, cost: 40 }]);
    const sale = await w.sell([{ variant: v, qty: 1.5 }]);
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    const base = {
      branch_id: w.tenant.branches[0].id,
      original_sale_id: sale.id,
      payments: [{ payment_method: 'CASH' as any, amount: 40 }],
    };
    const line = (quantity: number) => ({
      sale_item_id: item.id,
      variant_id: v.id,
      batch_id: v.batches[0].id,
      quantity,
    });
    await returns.create(cid(), uid(), { ...base, items: [line(0.5)] });
    expect(Number((await stored(v.batches[0].id)).quantity)).toBe(9);
    const leg = await db.saleItemBatch.findFirstOrThrow({
      where: { sale_item_id: item.id },
    });
    expect(Number(leg.returned_quantity)).toBe(0.5);
    const over = await failure(
      returns.create(cid(), uid(), { ...base, items: [line(1.1)] }),
    );
    expect(over).toBeInstanceOf(BadRequestException);
    expect(over.message).toMatch(/exceeds available quantity/);
  });

  it('[BE-DEC-006] {InventoryBatchService.create} {InventoryAdjustmentService.create} (happy-path) a purchase of 10.5 and an adjustment of -0.25 are kept to the gram; a whole-number unit refuses both', async () => {
    const v = await rice([]);
    const made: any = await batches.create(cid(), uid(), {
      variant_id: v.id,
      branch_id: w.tenant.branches[0].id,
      batch_number: 'R-1',
      quantity: 10.5,
      cost_price: 40,
    } as any);
    expect(Number(made.quantity)).toBe(10.5);
    await adjustments.create(cid(), uid(), {
      variant_id: v.id,
      branch_id: w.tenant.branches[0].id,
      batch_id: made.id,
      quantity_change: -0.25,
      reason: 'Spilled',
    });
    expect(Number((await stored(made.id)).quantity)).toBe(10.25);

    const whole = await w.stock({ price: 10, batches: [] });
    const refused = await failure(
      batches.create(cid(), uid(), {
        variant_id: whole.id,
        branch_id: w.tenant.branches[0].id,
        batch_number: 'W-1',
        quantity: 2.5,
        cost_price: 5,
      } as any),
    );
    expect(refused).toBeInstanceOf(BadRequestException);
  });

  it('[BE-DEC-007] {UnitService.update} (failure) decimals cannot be turned off while stock of the unit has a fraction; they can once it is whole', async () => {
    const v = await rice([{ qty: 2.5, cost: 40 }]);
    const unitId = v.sale_unit_id;
    const error = await failure(
      units.update(unitId, { allow_decimals: false }, cid()),
    );
    expect(error).toBeInstanceOf(ConflictException);
    await adjustments.create(cid(), uid(), {
      variant_id: v.id,
      branch_id: w.tenant.branches[0].id,
      batch_id: v.batches[0].id,
      quantity_change: 0.5,
      reason: 'Recount',
    });
    await units.update(unitId, { allow_decimals: false }, cid());
    expect(
      (await db.unit.findUniqueOrThrow({ where: { id: unitId } }))
        .allow_decimals,
    ).toBe(false);
  });

  it('[BE-DEC-008] {UnitService.create} (happy-path) a new unit is whole-number by default and can be made decimal', async () => {
    const plain: any = await units.create({ name: 'Piece' }, cid());
    expect(plain.allow_decimals).toBe(false);
    const kg: any = await units.create(
      { name: 'Kilogram', allow_decimals: true },
      cid(),
    );
    expect(kg.allow_decimals).toBe(true);
  });
});
