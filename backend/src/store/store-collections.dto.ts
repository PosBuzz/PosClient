import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/** Web fields of a category or tag; a field that is not sent stays as it is */
export class UpdateCollectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'The web address can have at most 80 characters.' })
  slug?: string;

  @IsOptional()
  @IsBoolean()
  is_visible?: boolean;

  /** Lower comes first */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @IsPositive()
  @Max(2147483647)
  cover_media_id?: number | null;
}
