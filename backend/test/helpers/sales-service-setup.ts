import { SalesService } from '../../src/consumer/sales/services/sales.service';

/** Mock Prisma/transaction/collaborators shared by the SalesService unit specs. */
export function setupSales() {
  const mk = (...names: string[]) =>
    Object.fromEntries(names.map((n) => [n, jest.fn()]));
  const tx: any = {
    sale: mk(
      'create',
      'update',
      'updateMany',
      'findFirst',
      'findUnique',
      'findUniqueOrThrow',
      'count',
    ),
    saleItem: mk('create', 'createMany', 'update', 'findMany'),
    saleItemBatch: mk('create'),
    saleRevenuePeriod: mk(
      'findMany',
      'findFirst',
      'create',
      'update',
      'delete',
    ),
    salePayment: mk('create', 'createMany', 'findMany', 'deleteMany'),
    inventoryBatch: mk('findFirst', 'findMany', 'update', 'findUnique'),
    inventoryAuditLog: mk('create', 'createMany'),
    inventoryAdjustment: mk('create'),
    productVariant: mk('findMany', 'findFirst'),
    customer: mk('findFirst', 'findUnique', 'update'),
    branch: mk('findFirst'),
    user: mk('findFirst'),
    promotion: mk('findFirst'),
    pendingDelivery: mk('create', 'update', 'findFirst'),
    promoCodeRedemption: mk('findUnique', 'delete'),
    promoCode: mk('updateMany'),
    return: mk('count', 'findMany'),
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  };
  const prisma: any = {
    ...tx,
    sale: mk(
      'create',
      'update',
      'updateMany',
      'findFirst',
      'findUnique',
      'findMany',
      'count',
      'aggregate',
      'groupBy',
    ),
    saleItem: mk('findMany', 'groupBy', 'aggregate', 'update', 'count'),
    salePayment: mk('findMany', 'groupBy', 'aggregate'),
    return: mk('findMany', 'count', 'aggregate', 'groupBy'),
    returnItem: mk('groupBy', 'findMany', 'aggregate'),
    returnPayment: mk('groupBy', 'findMany', 'aggregate'),
    rewardsPointTransaction: mk('findMany'),
    promotion: mk('findMany', 'findFirst'),
    branch: mk('findFirst', 'findMany', 'findUnique'),
    user: mk('findMany', 'findFirst'),
    customer: mk('findFirst', 'findMany'),
    consumer: mk('findUnique'),
    productVariant: mk(
      'findMany',
      'findFirst',
      'findUnique',
      'groupBy',
      'count',
    ),
    inventoryBatch: mk('findMany', 'findFirst', 'aggregate'),
    operationalCost: mk('findMany', 'aggregate'),
    deliveryPartnerSettlement: mk('groupBy'),
    deliveryPartnerTransaction: mk('groupBy'),
    deliveryPartner: mk('findMany'),
    expense: mk('findMany'),
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
  };
  const rewards: any = mk(
    'earnPoints',
    'adjustPoints',
    'processCreditPayment',
    'processCreditRefund',
    'validateCreditPayment',
    'getSettings',
    'expireIfDue',
  );
  // No online orders of the Online Store unless a test says so
  prisma.saleRevenuePeriod.findMany.mockResolvedValue([]);
  // The status sync of an online order sees a sale that counts when saved unless a test says otherwise
  tx.sale.findUniqueOrThrow.mockResolvedValue({});
  rewards.getSettings.mockResolvedValue({
    allow_partial_redemption: true,
    earn_on_sale_only: true,
  });
  const promotions: any = mk(
    'assertAndCalculateDiscount',
    'closePromotionIfExhausted',
  );
  prisma.deliveryPartnerSettlement.groupBy.mockResolvedValue([]);
  prisma.deliveryPartnerTransaction.groupBy.mockResolvedValue([]);
  prisma.deliveryPartner.findMany.mockResolvedValue([]);
  const outbox: any = mk('record');
  const service = new SalesService(
    prisma,
    rewards,
    {} as any,
    promotions,
    outbox,
  );
  return { prisma, tx, rewards, promotions, outbox, service };
}
