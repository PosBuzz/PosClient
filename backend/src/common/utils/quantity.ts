import { Prisma } from '@prisma/client';

/** What a quantity column gives (a Decimal) or code passes around (a number) */
export type Decimalish = Prisma.Decimal | number | string;

/** Stock and sale quantities have up to three decimals (a unit may allow 1.5 kg) */
export const QUANTITY_DECIMALS = 3;
const SCALE = 10 ** QUANTITY_DECIMALS;

/**
 * A stored quantity (a Prisma Decimal, from a column) as a plain number, rounded to three decimals so adding and subtracting
 * quantities in code never leaves float noise such as 0.30000000000000004.
 */
export function qty(
  value: Prisma.Decimal | number | string | null | undefined,
): number {
  if (value === null || value === undefined) return 0;
  return Math.round(Number(value) * SCALE) / SCALE;
}

export const asQty = qty;

/** Whether a number is a quantity the database can hold: positive, with at most three decimals */
export function isQuantity(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 999_999_999 &&
    Math.abs(Math.round(value * SCALE) - value * SCALE) < 1e-6
  );
}

/** Whether a quantity is a whole number */
export const isWhole = (value: number): boolean => Number.isInteger(value);

/** What a shop is told when a quantity has decimals but the product's unit does not allow them */
export const wholeNumbersOnly = (variantId: number) =>
  `Product variant ${variantId} is sold in whole numbers. Turn on "Allow decimals" for its unit to use quantities like 1.5.`;

/**
 * The variants among `lines` whose quantity has decimals while their sale unit does not allow decimals. Whole quantities are
 * always fine, so this reads the database only when some line has a fraction.
 */
export async function variantsRefusingDecimals(
  db: Pick<Prisma.TransactionClient, 'productVariant'>,
  lines: { variant_id: number; quantity: number }[],
): Promise<number[]> {
  const fractional = [
    ...new Set(
      lines
        .filter((line) => !Number.isInteger(line.quantity))
        .map((line) => line.variant_id),
    ),
  ];
  if (!fractional.length) return [];
  const rows = await db.productVariant.findMany({
    where: { id: { in: fractional } },
    select: { id: true, sale_unit: { select: { allow_decimals: true } } },
  });
  const allowed = new Set(
    rows.filter((row) => row.sale_unit.allow_decimals).map((row) => row.id),
  );
  return fractional.filter((id) => !allowed.has(id));
}
