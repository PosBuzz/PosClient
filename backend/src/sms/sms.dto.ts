import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const MAX_POISHA = 2_000_000_000;

export class SetPriceDto {
  @IsInt()
  @Min(0)
  @Max(100_000)
  price_poisha: number;

  @IsInt()
  @Min(0)
  @Max(100_000)
  platform_fee_poisha: number;
}

export class CreditDto {
  @IsIn(['TOPUP', 'ADJUSTMENT'])
  kind: 'TOPUP' | 'ADJUSTMENT';

  /** Whole poisha: ৳500 is 50000. An adjustment may be negative. */
  @IsInt()
  @Min(-MAX_POISHA)
  @Max(MAX_POISHA)
  amount_poisha: number;

  /** Bank, bKash or invoice number; required for a top-up */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** Lets a repeated request (a double click, a retry) credit only once */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotency_key?: string;
}

export class FreeCreditRunDto {
  /** `YYYY-MM` (Dhaka month); defaults to the current month */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

export class PlatformControlDto {
  @IsOptional()
  @IsBoolean()
  promotional_paused?: boolean;

  @IsOptional()
  @IsBoolean()
  transactional_paused?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class ShopControlDto {
  @IsBoolean()
  paused: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class StatementQueryDto {
  /** The `nextBefore` of the previous page */
  @IsOptional()
  @Matches(/^\d{1,18}$/)
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  take?: number;
}

export class SetLowBalanceDto {
  @IsInt()
  @Min(0)
  @Max(MAX_POISHA)
  low_balance_threshold_poisha: number;
}

export class QuoteDto {
  @IsString()
  @MaxLength(2000)
  body: string;

  /** Quote for a masked sender; default non-masked */
  @IsOptional()
  @IsBoolean()
  masked?: boolean;

  /** `T` transactional or `P` promotional; default `P` */
  @IsOptional()
  @IsIn(['T', 'P'])
  type?: 'T' | 'P';
}

/**
 * A one-off message from the shop (PLAN section 22.5 "Send SMS", to one customer). The route is always promotional: the system
 * decides the route from what the message is, never the user (22.4), and a hand-written text is not triggered by the
 * customer's own activity.
 */
export class SendSmsDto {
  /** A Bangladeshi mobile, any common spelling; or leave out and give `customer_id` */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  to?: string;

  /** One of the shop's customers; the message goes to the customer's phone */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customer_id?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body: string;

  /** One of the sender IDs the shop may use; leave out for the shop's default */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  sender_id?: string;

  /** Made by the screen once per message, so a double click or retry sends once */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  idempotency_key: string;
}
