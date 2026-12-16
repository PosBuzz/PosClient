import { StoreFreeOverScope } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class UpdateStoreSettingsDto {
  /** Delivery fee inside Dhaka, in taka */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000)
  inside_dhaka?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000)
  outside_dhaka?: number;

  /** Orders at or above this total ship free; null switches the rule off */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000000)
  free_over?: number | null;

  @IsOptional()
  @IsEnum(StoreFreeOverScope)
  free_over_scope?: StoreFreeOverScope;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  few_left_threshold?: number;

  /** A Pending web order gives its stock hold back after this many hours (default 48) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  hold_expiry_hours?: number;

  @IsOptional()
  @IsBoolean()
  cod_enabled?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  cod_instructions?: string | null;

  /** Renames the online branch */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  online_branch_name?: string;
}

export class ChooseOnlineBranchDto {
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  branch_id!: number;
}

export class BlockPhoneDto {
  @IsString({ message: 'Enter a Bangladesh mobile number' })
  @MaxLength(20, { message: 'Enter a Bangladesh mobile number' })
  phone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'The reason can be up to 200 characters' })
  reason?: string;
}
