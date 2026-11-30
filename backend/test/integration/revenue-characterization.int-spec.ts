import { getPrisma, disconnect } from '../helpers/db';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { figures, figuresShop, sellAt } from '../helpers/figures';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { at, iso } from './reports/scenario';

/**
 * Characterization (written before online orders started to count from Confirmed, D-091): how sales that must NOT
 * change are counted. A shop without an Online branch counts every sale, online or not, from the moment it is saved,
 * and its order statuses never move a figure.
 */
describe('how sales outside the Online Store are counted', () => {
  const db = getPrisma();
  const DAY = '2026-03-14';
  let boot: Boot;
  let w: World;
  let shop: Awaited<ReturnType<typeof figuresShop>>;

  beforeAll(async () => {
    boot = await bootDomain();
  });
  afterAll(async () => {
    await boot.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
    shop = await figuresShop(db, w);
  });
  afterEach(() => w.check());

  const read = () =>
    figures(
      db,
      boot,
      w.tenant.consumer.id,
      shop.customer.id,
      shop.variant.id,
      DAY,
    );
  const sell = (extra: object, pay: number | null | 'full') =>
    sellAt(
      db,
      boot,
      w,
      [{ variant: shop.variant, qty: 2 }],
      { customer_id: shop.customer.id, ...extra },
      pay,
      DAY,
    );

  /** Two units at 100, half paid */
  const counted = {
    eod_count: 1,
    eod_amount: 200,
    eod_net: 200,
    eod_due: 100,
    dash_count: 1,
    dash_total: 200,
    dash_due: 100,
    dash_net: 200,
    stats_count: 1,
    stats_net: 200,
    customer_count: 1,
    customer_due: 100,
    partial_due_sales: 1,
    staff_net: 200,
    variant_qty: 2,
    variant_net: 200,
    detail_net: 200,
    target_sold: 2,
    list_total: 200,
    list_due: 100,
    points: 0,
  };

  it('[BE-REV-001] an online order of a shop without an Online branch counts when saved, and no status moves a figure', async () => {
    const sale = await sell({ is_online_order: true }, 100);
    const before = await read();
    expect(before).toEqual({ ...counted, eod_online: 200, online_today: 200 });
    for (const status of [
      'CONFIRMED',
      'DELIVERED',
      'RETURNED',
      'CANCELLED',
      'PENDING',
    ]) {
      await at(iso('12:00', DAY), () =>
        boot
          .get(SalesService)
          .updateOnlineOrderStatus(
            sale.id,
            { status } as any,
            w.tenant.consumer.id,
            w.tenant.adminUser.id,
          ),
      );
      expect(await read()).toEqual(before);
    }
  });

  it('[BE-REV-002] a delivery-later sale counts when saved, whether it is later delivered or cancelled', async () => {
    const delivered = await sell({ is_delivery_later: true }, 100);
    const before = await read();
    expect(before).toEqual({ ...counted, eod_online: 0, online_today: 0 });
    await boot
      .get(SalesService)
      .completePendingDelivery(
        delivered.id,
        w.tenant.consumer.id,
        w.tenant.adminUser.id,
      );
    expect(await read()).toEqual(before);
    const cancelled = await sell({ is_delivery_later: true }, 100);
    const both = await read();
    await boot
      .get(SalesService)
      .cancelPendingDelivery(cancelled.id, w.tenant.consumer.id);
    expect(await read()).toEqual(both);
    expect(both.eod_count).toBe(2);
  });

  it('[BE-REV-003] a paid counter sale counts at once and earns its points when saved', async () => {
    await sell({}, 'full');
    expect(await read()).toEqual({
      ...counted,
      eod_online: 0,
      online_today: 0,
      eod_due: 0,
      dash_due: 0,
      customer_due: 0,
      partial_due_sales: 0,
      list_due: 0,
      points: 200,
    });
  });
});
