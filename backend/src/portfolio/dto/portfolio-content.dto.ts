import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdatePortfolioSettingsDto {
  @IsString() @IsNotEmpty() @MaxLength(120) site_name: string;
  @IsString() @IsNotEmpty() @MaxLength(200) title: string;
  @IsString() @IsNotEmpty() @MaxLength(600) description: string;
  @IsString() @IsNotEmpty() @MaxLength(300) url: string;
  @IsString() @IsNotEmpty() @MaxLength(300) og_image: string;
  @IsString() @IsNotEmpty() @MaxLength(120) author: string;
  @IsString() @IsNotEmpty() @MaxLength(200) contact_email: string;
  @IsString() @IsNotEmpty() @MaxLength(200) sales_email: string;
  @IsString() @IsNotEmpty() @MaxLength(120) phone: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  keywords: string[];
}
