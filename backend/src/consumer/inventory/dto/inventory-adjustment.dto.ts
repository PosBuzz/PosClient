import { IsInt, IsString, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';
import { IsQuantityValue } from '../../../common/validators/is-quantity';

export class CreateInventoryAdjustmentDto {
  @IsInt()
  @Type(() => Number)
  variant_id: number;

  @IsInt()
  @Type(() => Number)
  branch_id: number;

  @IsInt()
  @Type(() => Number)
  batch_id: number;

  @IsQuantityValue({ signed: true })
  @Type(() => Number)
  quantity_change: number;

  @IsString()
  reason: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
