import { getPrisma, disconnect } from '../helpers/db';
import { findViolations } from '../helpers/invariants';
import { Boot, World, bootDomain, newWorld } from '../helpers/domain';
import { figuresShop } from '../helpers/figures';
import { webOrders } from '../helpers/web-orders';
import { createPromotion } from '../factories';
import { PromotionsService } from '../../src/consumer/promotions/services/promotions.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';

/**
 * A cancelled web order gives its promotion use back; one waiting to be confirmed still holds it (the limit cannot be passed
 * while orders are open); a confirmed one is a use.
 */
describe('promotion uses of web orders', () => {
  const db = getPrisma();
  const D1 = '2026-03-10';
  const D2 = '2026-03-11';
  let boot: Boot;
  let w: World;
  let web: ReturnType<typeof webOrders>;
  let promotions: PromotionsService;

  beforeAll(async () => {
    boot = await bootDomain();
    promotions = boot.get(PromotionsService);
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
    web = webOrders(
      db,
      boot,
      w,
      await figuresShop(db, w),
      boot.get(SalesService),
    );
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
    await w.check();
  });

  const used = async (promotionId: number) => {
    const consumerId = w.tenant.consumer.id;
    const one: any = await promotions.findOne(promotionId, consumerId);
    const list: any = await promotions.getPromotionSales(
      promotionId,
      {},
      consumerId,
    );
    return {
      count: one.sales_count,
      discount: one.total_discount_given,
      listed: list.meta?.total ?? list.data?.length,
    };
  };

  it('[BE-WPROMO-001] {PromotionsService.findOne} {PromotionsService.getPromotionSales} a cancelled web order gives its promotion use back, a pending or confirmed one holds it', async () => {
    const promotion = await createPromotion(db, w.tenant);
    const take = async (id: number) =>
      db.sale.update({
        where: { id },
        data: { promotion_id: promotion.id, promotion_discount: 20 },
      });
    const pending = await web.place(D1);
    const confirmed = await web.place(D1, { confirmOn: D1 });
    const cancelled = await web.place(D1, { confirmOn: D1 });
    const returned = await web.place(D1, { confirmOn: D1 });
    for (const sale of [pending, confirmed, cancelled, returned]) {
      await take(sale.id);
    }
    expect(await used(promotion.id)).toEqual({
      count: 4,
      discount: 80,
      listed: 4,
    });
    await web.move(cancelled.id, 'CANCELLED', D2);
    await web.move(returned.id, 'RETURNED', D2);
    expect(await used(promotion.id)).toEqual({
      count: 2,
      discount: 40,
      listed: 2,
    });
    // reopening is not possible without money back, but a cancelled order moved to Confirmed again holds the use again
    await web.move(cancelled.id, 'CONFIRMED', D2, '12:00');
    expect(await used(promotion.id)).toEqual({
      count: 3,
      discount: 60,
      listed: 3,
    });
  });
});
