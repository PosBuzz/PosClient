import {
  ArrayMinSize,
  IsInt,
  IsString,
  IsOptional,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IsQuantityValue } from '../../../common/validators/is-quantity';

export class TransferItemDto {
  @IsInt()
  @Type(() => Number)
  batch_id: number;

  @IsQuantityValue()
  @Type(() => Number)
  quantity: number;
}

export class CreateInventoryTransferDto {
  @IsInt()
  @Type(() => Number)
  source_branch_id: number;

  @IsInt()
  @Type(() => Number)
  destination_branch_id: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => TransferItemDto)
  items: TransferItemDto[];
}
