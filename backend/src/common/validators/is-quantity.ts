import { ValidationOptions, registerDecorator } from 'class-validator';
import { QUANTITY_DECIMALS } from '../utils/quantity';

interface QuantityOptions {
  /** A change of stock may take away (negative) as well as add; zero is never a quantity */
  signed?: boolean;
  /** Largest quantity allowed */
  max?: number;
}

/**
 * A quantity: a number with at most three decimals, above zero (or not zero, when `signed`). Whether it may have decimals at
 * all depends on the unit of the product, which the service checks (`assertQuantityFits`); here the shape is checked only.
 */
export function IsQuantityValue(
  options: QuantityOptions = {},
  validation?: ValidationOptions,
) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: 'isQuantityValue',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a number above zero with at most ${QUANTITY_DECIMALS} decimals`,
        ...validation,
      },
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            return false;
          }
          if (value === 0 || (!options.signed && value < 0)) return false;
          if (Math.abs(value) > (options.max ?? 999_999_999)) return false;
          const scaled = Math.abs(value) * 10 ** QUANTITY_DECIMALS;
          return Math.abs(Math.round(scaled) - scaled) < 1e-6;
        },
      },
    });
  };
}
