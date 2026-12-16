import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/** A per-shop exception to its plan for one feature: trial until a date, paid add-on, support exception. */
export class UpsertConsumerFeatureOverrideDto {
  // false switches a feature the plan has off for this shop
  @IsBoolean()
  enabled: boolean;

  // Null / omitted = unlimited (a limit replaces the plan's limit for this shop)
  @IsOptional()
  @IsInt()
  @Min(0)
  limit_value?: number | null;

  // Null / omitted = never expires
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expires_at?: Date | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}
