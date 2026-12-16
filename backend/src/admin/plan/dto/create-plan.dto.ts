import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { PlanFeatureDto } from './plan-feature.dto';

export class CreatePlanDto {
  @IsString()
  name: string;

  @IsInt()
  price: number;

  // Null / omitted = unlimited products for consumers on this plan
  @IsOptional()
  @IsInt()
  @Min(1)
  max_products?: number | null;

  @IsArray()
  permission_ids: number[];

  // Features the plan includes ([{ key, limit }]); omitted = none on create, unchanged on update
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlanFeatureDto)
  features?: PlanFeatureDto[];
}
