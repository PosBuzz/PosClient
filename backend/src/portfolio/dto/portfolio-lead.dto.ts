import { PortfolioLeadStatus, PortfolioLeadType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreatePortfolioLeadDto {
  @IsEnum(PortfolioLeadType) type: PortfolioLeadType;
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string;
  // A number to call back: digits with an optional leading +, spaces, dashes and brackets (7 to 15 digits).
  @IsString()
  @MaxLength(60)
  @Matches(/^\+?[\d\s\-()]{7,25}$/, { message: 'Enter a valid phone number' })
  @Matches(/^(?:\D*\d){7,15}\D*$/, { message: 'Enter a valid phone number' })
  phone: string;
  @IsOptional() @IsString() @MaxLength(200) business_name?: string;
  @IsOptional() @IsString() @MaxLength(60) industry?: string;
  @IsOptional() @IsString() @MaxLength(20) locations?: string;
  @IsOptional() @IsString() @MaxLength(4000) message?: string;
  @IsOptional() @IsString() @MaxLength(200) source_page?: string;
  // Honeypot: real users never fill this in, bots do.
  @IsOptional() @IsString() @MaxLength(200) company_website?: string;
}

export class UpdatePortfolioLeadDto {
  @IsOptional() @IsEnum(PortfolioLeadStatus) status?: PortfolioLeadStatus;
  @IsOptional() @IsString() @MaxLength(4000) notes?: string;
}

export class PortfolioLeadQueryDto {
  @IsOptional() @IsEnum(PortfolioLeadStatus) status?: PortfolioLeadStatus;
  @IsOptional() @IsEnum(PortfolioLeadType) type?: PortfolioLeadType;
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() take?: number;
}
