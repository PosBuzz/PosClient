import { NotFoundException } from '@nestjs/common';
import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { InventoryBatchService } from '../../src/consumer/inventory/services/inventory-batch.service';

describe('which sales drew from a batch', () => {
  const db = getPrisma();
  let boot: Boot;
  let w: World;
  let batches: InventoryBatchService;

  beforeAll(async () => {
    boot = await bootDomain();
    batches = boot.get(InventoryBatchService);
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
  });
  afterEach(() => w.check());

  const twoBatches = async () => {
    const v = await w.stock({
      price: 100,
      batches: [
        { qty: 5, cost: 40, createdAt: new Date('2026-03-01T10:00:00Z') },
        { qty: 5, cost: 40, createdAt: new Date('2026-03-02T10:00:00Z') },
      ],
    });
    const [oldest, newest] = await db.inventoryBatch.findMany({
      where: { variant_id: v.id },
      orderBy: { created_at: 'asc' },
    });
    return { v, oldest, newest };
  };
  const cid = () => w.tenant.consumer.id;

  it('[BE-BSALE-001] {InventoryBatchService.sales} (happy-path) lists each sale that took units from the batch, a chosen batch apart from the oldest one', async () => {
    const { v, oldest, newest } = await twoBatches();
    const chosen = await w.sell([{ variant: v, qty: 2, batchId: newest.id }], {
      customer_name: 'Rina',
    });
    const auto = await w.sell([{ variant: v, qty: 3 }], {
      customer_name: 'Karim',
    });

    const fromNewest = await batches.sales(newest.id, cid());
    expect(fromNewest.batch.batch_number).toBe(newest.batch_number);
    expect(
      fromNewest.sales.map((row) => [
        row.sale_id,
        row.customer_name,
        row.quantity,
      ]),
    ).toEqual([[chosen.id, 'Rina', 2]]);

    const fromOldest = await batches.sales(oldest.id, cid());
    expect(
      fromOldest.sales.map((row) => [
        row.sale_id,
        row.customer_name,
        row.quantity,
      ]),
    ).toEqual([[auto.id, 'Karim', 3]]);
  });

  it('[BE-BSALE-002] {InventoryBatchService.sales} (failure) (cross-tenant) another shop’s batch is a 404 and a deleted sale is not listed', async () => {
    const { v, newest } = await twoBatches();
    const sale = await w.sell([{ variant: v, qty: 1, batchId: newest.id }]);
    await db.sale.update({
      where: { id: sale.id },
      data: { deleted_at: new Date() },
    });
    expect((await batches.sales(newest.id, cid())).sales).toEqual([]);

    const error = await batches.sales(newest.id, w.bystander.consumer.id).then(
      () => null,
      (e) => e,
    );
    expect(error).toBeInstanceOf(NotFoundException);
  });
});
