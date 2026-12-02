import { bootDomain, Boot } from '../helpers/domain';
import { getPrisma, resetDb, disconnect } from '../helpers/db';
import { createBatch, createTenant, createVariant, Tenant } from '../factories';
import { InventoryAdjustmentService } from '../../src/consumer/inventory/services/inventory-adjustment.service';
import { InventoryBatchService } from '../../src/consumer/inventory/services/inventory-batch.service';
import { InventoryService } from '../../src/consumer/inventory/services/inventory.service';
import { PurchasePaymentsService } from '../../src/consumer/purchase-payments/services/purchase-payments.service';
import { ProductAuditService } from '../../src/product-audit/services/product-audit.service';

/**
 * Rows saved in the same instant (one request, an import, a frozen clock) tie on their date. Every list must still
 * have one order, or pages overlap and the same request answers differently from one run to the next.
 */
/**
 * Rows saved in the same instant (one request, an import, a frozen clock) tie on their date. Every list must still
 * have one order, or pages overlap and the same request answers differently from one run to the next. Without a full
 * order Postgres returns tied rows as the plan happens to read them, so the rows are written once with their ids
 * going up and once going down: a list that leaves the tie open fails in at least one of the two.
 */
describe.each([
  ['ids written upwards', [1, 2, 3]],
  ['ids written downwards', [3, 2, 1]],
])('lists have one order when dates tie (%s)', (_name, writeOrder) => {
  const db = getPrisma();
  const INSTANT = new Date('2026-03-14T12:00:00.000Z');
  let boot: Boot;
  let tenant: Tenant;
  const variantIds = [101, 102, 103];
  const batchIds = [201, 202, 203];
  const adjustmentIds = [301, 302, 303];
  const eventIds = [401, 402, 403];

  const ids = (rows: { id: number }[]) => rows.map((row) => row.id);
  const descending = (values: number[]) => [...values].sort((a, b) => b - a);
  const ascending = (values: number[]) => [...values].sort((a, b) => a - b);

  beforeAll(async () => {
    boot = await bootDomain();
    await resetDb();
    tenant = await createTenant(db);
    for (const n of writeOrder) {
      await createVariant(db, tenant, {
        id: 100 + n,
        alert_quantity: 100,
        created_at: INSTANT,
      });
    }
    for (const n of writeOrder) {
      await createBatch(db, tenant, {
        id: 200 + n,
        variant_id: variantIds[0],
        created_at: INSTANT,
      });
    }
    for (const variant_id of variantIds.slice(1)) {
      await createBatch(db, tenant, {
        id: variant_id + 110,
        variant_id,
        created_at: INSTANT,
      });
    }
    for (const n of writeOrder) {
      await db.inventoryAdjustment.create({
        data: {
          id: 300 + n,
          variant_id: variantIds[0],
          branch_id: tenant.branches[0].id,
          batch_id: batchIds[0],
          quantity_change: 1,
          reason: 'Stock Count Correction',
          created_by_user_id: tenant.adminUser.id,
          created_at: INSTANT,
        },
      });
      await db.inventoryAuditLog.create({
        data: {
          id: 400 + n,
          consumer_id: tenant.consumer.id,
          branch_id: tenant.branches[0].id,
          variant_id: variantIds[0],
          batch_id: batchIds[0],
          inventoryBatchId: batchIds[0],
          event_type: 'ADJUSTMENT',
          quantity_delta: 1,
          quantity_after: 10,
          created_by_user_id: tenant.adminUser.id,
          created_at: INSTANT,
        },
      });
    }
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });

  it('[BE-ORDER-001] {InventoryAdjustmentService.findAll} lists adjustments newest id first, without overlap between pages', async () => {
    const service = boot.get(InventoryAdjustmentService);
    const all = await service.findAll(tenant.consumer.id, {});
    expect(ids(all.data)).toEqual(descending(adjustmentIds));
    const pages: number[] = [];
    for (const page of [1, 2, 3]) {
      const one = await service.findAll(tenant.consumer.id, { page, limit: 1 });
      pages.push(...ids(one.data));
    }
    expect(pages).toEqual(descending(adjustmentIds));
  });

  it('[BE-ORDER-002] {InventoryBatchService.findAll} lists batches newest id first', async () => {
    const result = await boot
      .get(InventoryBatchService)
      .findAll(tenant.consumer.id, {});
    const got = ids(result.data);
    expect(got).toEqual(descending(got));
    expect(got).toHaveLength(5);
  });

  it('[BE-ORDER-003] {PurchasePaymentsService.getPurchaseBatches} lists purchase batches newest id first', async () => {
    const result = await boot
      .get(PurchasePaymentsService)
      .getPurchaseBatches({}, tenant.consumer.id);
    const got = ids(result.data);
    expect(got).toEqual(descending(got));
    expect(got).toHaveLength(5);
  });

  it('[BE-ORDER-004] {InventoryService.getInventoryMovementHistory} lists movements of one instant newest id first', async () => {
    const result = await boot
      .get(InventoryService)
      .getInventoryMovementHistory(variantIds[0], tenant.consumer.id, {});
    expect(ids(result.data)).toEqual(descending(adjustmentIds));
  });

  it('[BE-ORDER-005] {InventoryService.getLowStockItems} lists low variants and their batches by id', async () => {
    const rows = await boot
      .get(InventoryService)
      .getLowStockItems(tenant.consumer.id);
    expect(rows.map((row) => row.id)).toEqual(ascending(variantIds));
  });

  it('[BE-ORDER-006] {InventoryService.getStockByVariant} lists variants of one instant newest id first', async () => {
    const result = await boot
      .get(InventoryService)
      .getStockByVariant(tenant.consumer.id, {});
    expect(ids(result.data)).toEqual(descending(variantIds));
  });

  it('[BE-ORDER-007] {ProductAuditService.getAuditData} lists batches and their events oldest id first', async () => {
    const report = await boot
      .get(ProductAuditService)
      .getAuditData(tenant.consumer.id, {
        variant_id: variantIds[0],
        start_date: '2026-03-01',
        end_date: '2026-03-31',
      });
    expect(report.batches.map((b: any) => b.batchInfo.id)).toEqual(
      ascending(batchIds),
    );
    // The purchase event of each batch has a low (sequence) id, then the three adjustments
    const events = ids(report.batches[0].events);
    expect(events).toEqual(ascending(events));
    expect(events.slice(1)).toEqual(eventIds);
  });
});
