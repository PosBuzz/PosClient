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
