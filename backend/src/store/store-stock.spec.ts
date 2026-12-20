import { combineStock, sellableByVariant, stockInfo } from './store-stock';

describe('storefront stock', () => {
  it.each([
    [-3, 'OUT_OF_STOCK', 'Out of stock', null, 0],
    [0, 'OUT_OF_STOCK', 'Out of stock', null, 0],
    [1, 'FEW_LEFT', 'Only 1 left', 1, 1],
    [5, 'FEW_LEFT', 'Only 5 left', 5, 5],
    [6, 'IN_STOCK', 'In stock', null, 6],
    [500, 'IN_STOCK', 'In stock', null, 20],
  ])(
    '[BE-SSTK-001] %i sellable units read %s and never show more than the threshold',
    (units, status, label, left, max) => {
      expect(stockInfo(units, 5)).toEqual({
        status,
        label,
        left,
        max_per_order: max,
      });
    },
  );

  it('[BE-SSTK-002] a threshold of zero never says few left', () => {
    expect(stockInfo(1, 0).status).toBe('IN_STOCK');
  });

  it.each([
    [0.3, 'OUT_OF_STOCK', 'Out of stock', null, 0.3],
    [2.5, 'FEW_LEFT', 'Only 2.5 left', 2.5, 2.5],
    [7.25, 'IN_STOCK', 'In stock', null, 7.25],
    [30.5, 'IN_STOCK', 'In stock', null, 20],
  ])(
    '[BE-SSTK-006] %f kg of a unit that allows decimals counts the real amount',
    (units, status, label, left, max) => {
      expect(stockInfo(units, 5, true)).toEqual(
        status === 'OUT_OF_STOCK'
          ? {
              status: 'FEW_LEFT',
              label: 'Only 0.3 left',
              left: 0.3,
              max_per_order: 0.3,
            }
          : { status, label, left, max_per_order: max },
      );
      expect(stockInfo(0, 5, true).status).toBe('OUT_OF_STOCK');
      expect(stockInfo(-1, 5, true).max_per_order).toBe(0);
    },
  );

  it('[BE-SSTK-003] a product takes the best variant: plenty beats few, few beats none', () => {
    expect(
      combineStock([stockInfo(0, 5), stockInfo(8, 5), stockInfo(30, 5)]),
    ).toMatchObject({ status: 'IN_STOCK', max_per_order: 20 });
    expect(
      combineStock([stockInfo(2, 5), stockInfo(4, 5), stockInfo(0, 5)]),
    ).toMatchObject({ status: 'FEW_LEFT', left: 4 });
    expect(combineStock([stockInfo(4, 5), stockInfo(2, 5)]).left).toBe(4);
    // the best stock may come first
    expect(
      combineStock([stockInfo(30, 5), stockInfo(8, 5)]).max_per_order,
    ).toBe(20);
    expect(combineStock([stockInfo(0, 5)]).status).toBe('OUT_OF_STOCK');
    expect(combineStock([]).status).toBe('OUT_OF_STOCK');
  });

  it('[BE-SSTK-005] without a given time, a batch dated before today is expired and one without a date is not', async () => {
    const db = {
      inventoryBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            variant_id: 1,
            quantity: 4,
            reserved_quantity: 0,
            expiry_date: new Date('2000-01-01T00:00:00Z'),
          },
          {
            variant_id: 1,
            quantity: 2,
            reserved_quantity: 0,
            expiry_date: null,
          },
        ]),
      },
    } as never;
    expect((await sellableByVariant(db, 1, [1])).get(1)).toBe(2);
  });

  it('[BE-SSTK-004] sellable is quantity minus reserved in the branch, without expired batches', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { variant_id: 1, quantity: 10, reserved_quantity: 4, expiry_date: null },
      {
        variant_id: 1,
        quantity: 3,
        reserved_quantity: 0,
        expiry_date: new Date('2030-01-02T00:00:00Z'),
      },
      {
        variant_id: 1,
        quantity: 50,
        reserved_quantity: 0,
        expiry_date: new Date('2029-12-31T00:00:00Z'),
      },
      { variant_id: 2, quantity: 2, reserved_quantity: 5, expiry_date: null },
    ]);
    const db = { inventoryBatch: { findMany } } as never;
    const result = await sellableByVariant(
      db,
      9,
      [1, 2, 3],
      new Date('2030-01-01T10:00:00Z'),
    );
    expect([...result]).toEqual([[1, 9]]);
    expect(findMany.mock.calls[0][0].where).toEqual({
      branch_id: 9,
      variant_id: { in: [1, 2, 3] },
    });
    expect((await sellableByVariant(db, 9, [])).size).toBe(0);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
