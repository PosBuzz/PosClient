import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { qty } from './quantity';

/** A field that holds a quantity: quantity, reserved_quantity, quantity_delta, qty ... */
const QUANTITY_KEY = /(^|_)(quantity|qty)(_|$)/;

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Quantities are stored with up to three decimals, so the database driver hands them over as Decimal, which JSON writes as a
 * string ("5.000"). The apps have always read quantities as numbers, so a quantity field of a response is written as one.
 * Prices and other money stay strings, as before.
 */
export function quantitiesAsNumbers<T>(value: T, key = ''): T {
  if (Array.isArray(value)) {
    return value.map((item) => quantitiesAsNumbers(item, key)) as T;
  }
  if (Prisma.Decimal.isDecimal(value)) {
    return (QUANTITY_KEY.test(key) ? qty(value) : value) as T;
  }
  if (isPlain(value)) {
    const out: Record<string, unknown> = {};
    for (const [name, inner] of Object.entries(value)) {
      out[name] = quantitiesAsNumbers(inner, name);
    }
    return out as T;
  }
  return value;
}

/**
 * Turns every Decimal found under a quantity key into a number, in place, so what the database client returns for the
 * quantity columns is a plain number as it always was (code that adds, compares or JSON-writes a quantity keeps working).
 * Prices and other money are left as Decimal. Query results are fresh objects owned by the caller, so changing them is safe.
 */
export function convertQuantitiesInPlace(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = convertQuantitiesInPlace(value[i], key);
    }
    return value;
  }
  if (Prisma.Decimal.isDecimal(value)) {
    return QUANTITY_KEY.test(key) ? qty(value) : value;
  }
  if (isPlain(value)) {
    for (const name of Object.keys(value)) {
      value[name] = convertQuantitiesInPlace(value[name], name);
    }
  }
  return value;
}

@Injectable()
export class QuantityJsonInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(map((data) => quantitiesAsNumbers(data)));
  }
}
