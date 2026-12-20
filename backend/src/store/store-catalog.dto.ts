import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsQuantityValue } from '../common/validators/is-quantity';

/**
 * Messages carry no full stop (the validation exception factory adds one).
 * Text with no control characters: the database refuses a NUL byte with a server error, so none gets that far */
// eslint-disable-next-line no-control-regex
const PRINTABLE = /^[^\u0000-\u001f\u007f]*$/;

const INT_MAX = 2147483647;
export const QUOTE_MAX_LINES = 30;
export const QUOTE_MAX_QTY = 99;
export const PRODUCT_PAGE_MAX = 48;

const FILTER_MESSAGE = 'That filter is not valid';
const SEARCH_MESSAGE = 'Search text must be 2 to 80 characters';
const SORT_MESSAGE = 'Sort by newest, price_asc or price_desc';
const CURSOR_MESSAGE = 'That page link is not valid';
const LIMIT_MESSAGE = `A page holds 1 to ${PRODUCT_PAGE_MAX} products`;
const ITEMS_MESSAGE = `A cart holds 1 to ${QUOTE_MAX_LINES} lines`;
const ITEM_MESSAGE = 'Each item needs a valid product';
const QTY_MESSAGE = `Quantity must be a number from 0.001 to ${QUOTE_MAX_QTY}, with at most three decimals`;
const AREA_MESSAGE = 'Choose inside or outside Dhaka';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** `GET /public/store/products` (docs/online-store/storefront-api.md 4.5) */
export class ProductListQueryDto {
  @IsOptional()
  @IsString({ message: FILTER_MESSAGE })
  @MaxLength(200, { message: FILTER_MESSAGE })
  @Matches(PRINTABLE, { message: FILTER_MESSAGE })
  category?: string;

  @IsOptional()
  @IsString({ message: FILTER_MESSAGE })
  @MaxLength(200, { message: FILTER_MESSAGE })
  @Matches(PRINTABLE, { message: FILTER_MESSAGE })
  tag?: string;

  @IsOptional()
  @Transform(trimmed)
  @IsString({ message: SEARCH_MESSAGE })
  @Length(2, 80, { message: SEARCH_MESSAGE })
  @Matches(PRINTABLE, { message: SEARCH_MESSAGE })
  q?: string;

  @IsOptional()
  @IsIn(['newest', 'price_asc', 'price_desc'], { message: SORT_MESSAGE })
  sort?: 'newest' | 'price_asc' | 'price_desc';

  @IsOptional()
  @IsString({ message: CURSOR_MESSAGE })
  @MaxLength(300, { message: CURSOR_MESSAGE })
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: LIMIT_MESSAGE })
  @Min(1, { message: LIMIT_MESSAGE })
  @Max(PRODUCT_PAGE_MAX, { message: LIMIT_MESSAGE })
  limit?: number;
}

export class QuoteItemDto {
  @IsInt({ message: ITEM_MESSAGE })
  @Min(1, { message: ITEM_MESSAGE })
  @Max(INT_MAX, { message: ITEM_MESSAGE })
  variant_id!: number;

  @IsQuantityValue({ max: QUOTE_MAX_QTY }, { message: QTY_MESSAGE })
  qty!: number;
}

/**
 * `POST /public/store/quote` (4.9). Only what is listed here is accepted: the route refuses any other field, so a price sent
 * by a browser is an error and not something silently ignored.
 */
export class QuoteRequestDto {
  @IsArray({ message: ITEMS_MESSAGE })
  @ArrayMinSize(1, { message: ITEMS_MESSAGE })
  @ArrayMaxSize(QUOTE_MAX_LINES, { message: ITEMS_MESSAGE })
  @IsObject({ each: true, message: ITEM_MESSAGE })
  @ValidateNested({ each: true, message: ITEM_MESSAGE })
  @Type(() => QuoteItemDto)
  items!: QuoteItemDto[];

  @IsOptional()
  @IsIn(['INSIDE_DHAKA', 'OUTSIDE_DHAKA'], { message: AREA_MESSAGE })
  area?: 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA';

  @IsOptional()
  @IsString({ message: 'That promo code is not valid' })
  @MaxLength(40, { message: 'That promo code is not valid' })
  promo_code?: string;

  @IsOptional()
  @IsString({ message: 'That phone number is not valid' })
  @MaxLength(20, { message: 'That phone number is not valid' })
  phone?: string;
}
