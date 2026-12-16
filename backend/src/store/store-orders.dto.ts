import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { GATEWAY_SLUGS, GatewaySlug } from './payments/gateway-adapter';
import { QUOTE_MAX_LINES, QuoteItemDto } from './store-catalog.dto';

/** Text with no control characters (the database refuses a NUL byte) */
// eslint-disable-next-line no-control-regex
const PRINTABLE = /^[^\u0000-\u001f\u007f]*$/;

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const KEY = 'The order reference is not valid';
const NAME = 'Enter your name (up to 100 characters)';
const PHONE = 'Enter a Bangladesh mobile number, like 01712345678';
const EMAIL = 'Enter a valid email address or leave it empty';
const LINE = 'Enter your full address (5 to 300 characters)';
const DISTRICT = 'The district can be up to 60 characters';
const NOTE = 'The note can be up to 300 characters';
const ITEMS = `An order holds 1 to ${QUOTE_MAX_LINES} lines`;
const ITEM = 'Each item needs a valid product';
const AREA = 'Choose inside or outside Dhaka';
const TERMS = 'Please accept the terms to place your order';
const TRACK = 'That value is not valid';
const PAYMENT_REF =
  'Enter the transaction ID from bKash or Nagad (6 to 20 letters and numbers)';

export class OrderCustomerDto {
  @Transform(trimmed)
  @IsString({ message: NAME })
  @Length(1, 100, { message: NAME })
  @Matches(PRINTABLE, { message: NAME })
  name!: string;

  @Transform(trimmed)
  @IsString({ message: PHONE })
  @MaxLength(20, { message: PHONE })
  phone!: string;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : trimmed({ value })))
  @IsEmail({}, { message: EMAIL })
  @MaxLength(120, { message: EMAIL })
  email?: string;
}

export class OrderAddressDto {
  @Transform(trimmed)
  @IsString({ message: LINE })
  @Length(5, 300, { message: LINE })
  @Matches(PRINTABLE, { message: LINE })
  line!: string;

  @IsIn(['INSIDE_DHAKA', 'OUTSIDE_DHAKA'], { message: AREA })
  area!: 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA';

  @IsOptional()
  @Transform(trimmed)
  @IsString({ message: DISTRICT })
  @MaxLength(60, { message: DISTRICT })
  @Matches(PRINTABLE, { message: DISTRICT })
  district?: string;

  @IsOptional()
  @Transform(trimmed)
  @IsString({ message: NOTE })
  @MaxLength(300, { message: NOTE })
  @Matches(PRINTABLE, { message: NOTE })
  note?: string;
}

export class OrderConsentDto {
  @Equals(true, { message: TERMS })
  terms!: true;

  @IsOptional()
  @IsBoolean({ message: 'Marketing consent must be yes or no' })
  marketing?: boolean;

  /** The visitor accepted the shop's tracking cookies (Meta, Google) on the website */
  @IsOptional()
  @IsBoolean({ message: 'Tracking consent must be yes or no' })
  tracking?: boolean;
}

const short = (field: string) => `${field} is too long`;

export class OrderTrackingDto {
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: short('utm_source') })
  utm_source?: string;
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: short('utm_medium') })
  utm_medium?: string;
  @IsOptional()
  @IsString()
  @MaxLength(150, { message: short('utm_campaign') })
  utm_campaign?: string;
  @IsOptional()
  @IsString()
  @MaxLength(150, { message: short('utm_term') })
  utm_term?: string;
  @IsOptional()
  @IsString()
  @MaxLength(150, { message: short('utm_content') })
  utm_content?: string;
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: short('fbclid') })
  fbclid?: string;
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: short('fbc') })
  fbc?: string;
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: short('fbp') })
  fbp?: string;
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: short('event_id') })
  event_id?: string;
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: short('gclid') })
  gclid?: string;
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: short('landing_path') })
  landing_path?: string;
}

/**
 * `POST /public/store/orders` (storefront-api.md 4.10). Only the listed fields are accepted: a price, total, discount or
 * order number sent by a browser is a 400. Everything that costs money is worked out by the server.
 */
export class OrderRequestDto {
  @IsString({ message: KEY })
  @Matches(/^[A-Za-z0-9_-]{16,64}$/, { message: KEY })
  idempotency_key!: string;

  @IsArray({ message: ITEMS })
  @ArrayMinSize(1, { message: ITEMS })
  @ArrayMaxSize(QUOTE_MAX_LINES, { message: ITEMS })
  @IsObject({ each: true, message: ITEM })
  @ValidateNested({ each: true, message: ITEM })
  @Type(() => QuoteItemDto)
  items!: QuoteItemDto[];

  @IsObject({ message: NAME })
  @ValidateNested()
  @Type(() => OrderCustomerDto)
  customer!: OrderCustomerDto;

  @IsObject({ message: LINE })
  @ValidateNested()
  @Type(() => OrderAddressDto)
  address!: OrderAddressDto;

  @IsIn(['COD', 'MANUAL_BKASH', 'MANUAL_NAGAD', 'ONLINE'], {
    message: 'Choose how you will pay',
  })
  payment_method!: 'COD' | 'MANUAL_BKASH' | 'MANUAL_NAGAD' | 'ONLINE';

  /** Which gateway, for `ONLINE` */
  @IsOptional()
  @IsIn([...GATEWAY_SLUGS], { message: 'Choose a payment method' })
  payment_gateway?: GatewaySlug;

  /** The transaction ID the customer got when sending money, for `MANUAL_BKASH` and `MANUAL_NAGAD` */
  @IsOptional()
  @Transform(trimmed)
  @IsString({ message: PAYMENT_REF })
  @Matches(/^[A-Za-z0-9]{6,20}$/, { message: PAYMENT_REF })
  payment_ref?: string;

  @IsOptional()
  @IsString({ message: 'That promo code is not valid' })
  @MaxLength(40, { message: 'That promo code is not valid' })
  promo_code?: string;

  @IsObject({ message: TERMS })
  @ValidateNested()
  @Type(() => OrderConsentDto)
  consent!: OrderConsentDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderTrackingDto)
  tracking?: OrderTrackingDto;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstile_token?: string;
}

/** `GET /public/store/orders/track?order=W-1042&phone=01712345678` */
export class TrackQueryDto {
  @Transform(trimmed)
  @IsString({ message: TRACK })
  @MaxLength(20, { message: TRACK })
  order!: string;

  @Transform(trimmed)
  @IsString({ message: TRACK })
  @MaxLength(20, { message: TRACK })
  phone!: string;
}
