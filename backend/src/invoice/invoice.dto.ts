import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { InvoiceChannel } from '@prisma/client';

/** Every field is optional: the screen sends what changed. `null` clears `enabled` (back to the default rule), `template`, `sender_id`. */
export class UpdateInvoiceSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean | null;

  @IsOptional()
  @IsEnum(InvoiceChannel)
  channel?: InvoiceChannel;

  @IsOptional()
  @IsBoolean()
  exclude_walk_in?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  disabled_branch_ids?: number[];

  @IsOptional()
  @IsString()
  @MaxLength(400)
  template?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  sender_id?: string | null;

  @IsOptional()
  @IsBoolean()
  send_on_return?: boolean;
}

/** The screen makes one key per click, so a double click sends once */
export class ResendInvoiceDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  idempotency_key: string;
}
