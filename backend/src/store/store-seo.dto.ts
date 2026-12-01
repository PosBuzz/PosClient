import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
} from 'class-validator';

/** The SEO & Google tab */
export class UpdateStoreSeoDto {
  /** "Let Google find my website" */
  @IsOptional()
  @IsBoolean()
  allow_search_engines?: boolean;

  /** The `content` value of Google Search Console's verification tag, not the whole tag; null removes it */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{10,120}$/, {
    message:
      'Paste only the long code from the tag (the part inside content="…"), without quotes or spaces.',
  })
  search_console_token?: string | null;

  /** Tell search engines the shop's address and phone number */
  @IsOptional()
  @IsBoolean()
  local_business_markup?: boolean;
}

export class AddStoreDomainDto {
  @IsString()
  hostname!: string;
}
