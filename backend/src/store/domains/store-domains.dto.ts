import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class SuspendDomainDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class AdminDomainsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(['WAITING_DNS', 'CHECKING', 'LIVE', 'NEEDS_ATTENTION', 'SUSPENDED'])
  status?:
    | 'WAITING_DNS'
    | 'CHECKING'
    | 'LIVE'
    | 'NEEDS_ATTENTION'
    | 'SUSPENDED';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
