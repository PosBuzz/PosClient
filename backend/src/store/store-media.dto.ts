import {
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
} from 'class-validator';
import { UPLOAD_MAX_BYTES } from '../consumer/uploads/upload-purposes';

/** What Cloudinary answered to a signed upload into the shop's `store` folder */
export class RegisterStoreMediaDto {
  @IsString()
  @MaxLength(200)
  public_id!: string;

  @IsIn(['jpg', 'jpeg', 'png', 'webp'], {
    message: 'Upload a JPG, PNG or WEBP picture.',
  })
  format!: string;

  @IsInt()
  @IsPositive()
  @Max(UPLOAD_MAX_BYTES, { message: 'The picture must be smaller than 3MB.' })
  bytes!: number;

  @IsInt()
  @IsPositive()
  @Max(30000)
  width!: number;

  @IsInt()
  @IsPositive()
  @Max(30000)
  height!: number;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  alt?: string;

  @IsOptional()
  @IsIn(['PRODUCT', 'CATEGORY', 'SITE'])
  kind?: 'PRODUCT' | 'CATEGORY' | 'SITE';
}
