import { Prisma } from '@prisma/client';
import { isQuantity, qty } from './quantity';
import { quantitiesAsNumbers } from './quantity-json.interceptor';

describe('quantities with decimals', () => {
  it('[BE-QTY-001] qty turns a stored quantity into a number without float noise', () => {
    expect(qty(new Prisma.Decimal('1.500'))).toBe(1.5);
    expect(qty(0.1 + 0.2)).toBe(0.3);
    expect(qty(null)).toBe(0);
    expect(qty(undefined)).toBe(0);
    expect(qty('2.250')).toBe(2.25);
  });

  it.each([
    [1, true],
    [1.5, true],
    [0.001, true],
    [2.125, true],
    [0, false],
    [-1, false],
    [1.5555, false],
    [Number.NaN, false],
    [Infinity, false],
    ['2', false],
    [1_000_000_000, false],
  ])('[BE-QTY-002] isQuantity(%j) is %s', (value, expected) => {
    expect(isQuantity(value)).toBe(expected);
  });

  it('[BE-QTY-003] a quantity field of a response is written as a number, money stays a string', () => {
    const body = {
      id: 1,
      quantity: new Prisma.Decimal('5.000'),
      reserved_quantity: new Prisma.Decimal('0.500'),
      cost_price: new Prisma.Decimal('41.37'),
      items: [{ quantity_delta: new Prisma.Decimal('-1.500'), note: 'x' }],
      _sum: { quantity: new Prisma.Decimal('7.250') },
      when: new Date('2027-01-01T00:00:00Z'),
    };
    const out = quantitiesAsNumbers(body);
    expect(out.quantity).toBe(5);
    expect(out.reserved_quantity).toBe(0.5);
    expect(out.items[0].quantity_delta).toBe(-1.5);
    expect(out._sum.quantity).toBe(7.25);
    expect(Prisma.Decimal.isDecimal(out.cost_price)).toBe(true);
    expect(out.when).toBe(body.when);
    expect(JSON.parse(JSON.stringify(out)).cost_price).toBe('41.37');
  });
});
