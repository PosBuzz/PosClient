import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const GALLERY_MAX = 10;
export const PUBLISH_BATCH_MAX = 100;
const INT_MAX = 2147483647;

export class ListStoreProductsDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @IsOptional()
  @IsIn(['all', 'published', 'unpublished'], {
    message: 'Choose all, published or unpublished.',
  })
  state?: 'all' | 'published' | 'unpublished';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class WebPriceDto {
  @IsInt()
  @IsPositive()
  @Max(INT_MAX)
  variant_id!: number;

  /** In taka; null goes back to the regular price */
  @ValidateIf((_, value) => value !== null)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'A website price is an amount with at most two decimals.' },
  )
  @Min(0.01, { message: 'A website price must be more than zero.' })
  @Max(10000000, { message: 'That website price is too large.' })
  web_price!: number | null;
}

export class GalleryImageDto {
  @IsInt()
  @IsPositive()
  @Max(INT_MAX)
  media_id!: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(160)
  alt?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @IsPositive()
  @Max(INT_MAX)
  variant_id?: number | null;
}

/** Everything the product's website page has; a field that is not sent stays as it is */
export class SaveStoreProductDto {
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'The web address can have at most 80 characters.' })
  slug?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(5000, {
    message: 'The web description can have at most 5000 characters.',
  })
  web_description?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(70, {
    message: 'The search title can have at most 70 characters.',
  })
  seo_title?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(200, {
    message: 'The search description can have at most 200 characters.',
  })
  seo_description?: string | null;

  @IsOptional()
  @IsBoolean()
  size_chart_enabled?: boolean;

  /** `{cols, rows}`; its shape is checked in the service */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  size_chart?: { cols: unknown; rows: unknown } | null;

  @IsOptional()
  @IsBoolean()
  ask_for_size?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8, {
    message: 'Choose at most 8 products that go well with it.',
  })
  @ArrayUnique()
  @IsInt({ each: true })
  @IsPositive({ each: true })
  @Max(INT_MAX, { each: true })
  goes_well_with?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique((price: WebPriceDto) => price?.variant_id)
  @ValidateNested({ each: true })
  @Type(() => WebPriceDto)
  prices?: WebPriceDto[];

  /** The whole gallery in order; the first picture is the main one */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GALLERY_MAX, {
    message: `A product can have at most ${GALLERY_MAX} website pictures.`,
  })
  @ArrayUnique((image: GalleryImageDto) => image?.media_id, {
    message: 'The same picture is in the list twice.',
  })
  @ValidateNested({ each: true })
  @Type(() => GalleryImageDto)
  images?: GalleryImageDto[];
}

export class PublishProductsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one product.' })
  @ArrayMaxSize(PUBLISH_BATCH_MAX, {
    message: `Choose at most ${PUBLISH_BATCH_MAX} products at a time.`,
  })
  @ArrayUnique()
  @IsInt({ each: true })
  @IsPositive({ each: true })
  @Max(INT_MAX, { each: true })
  product_ids!: number[];
}
