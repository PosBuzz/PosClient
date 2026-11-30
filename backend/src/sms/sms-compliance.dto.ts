import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  MaskingDocumentKind,
  MaskingRequestStatus,
  SmsDeliveryStatus,
  SmsMessageStatus,
} from '@prisma/client';

export class CreateSenderIdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  sender: string;

  @IsBoolean()
  masked: boolean;

  /** A non-masked ID every shop may use without an assignment */
  @IsOptional()
  @IsBoolean()
  shared?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class SetActiveDto {
  @IsBoolean()
  active: boolean;
}

export class AssignSenderDto {
  @IsInt()
  @Min(1)
  sender_id: number;

  @IsOptional()
  @IsBoolean()
  default_transactional?: boolean;

  @IsOptional()
  @IsBoolean()
  default_promotional?: boolean;
}

export class MaskingDocumentDto {
  @IsEnum(MaskingDocumentKind)
  kind: MaskingDocumentKind;

  @IsString()
  @MaxLength(500)
  url: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  public_id?: string;
}

export class SubmitMaskingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  brand_name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsArray()
  @ArrayMinSize(4)
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => MaskingDocumentDto)
  documents: MaskingDocumentDto[];
}

export class MaskingStatusQueryDto {
  @IsOptional()
  @IsEnum(MaskingRequestStatus)
  status?: MaskingRequestStatus;
}

export class ForwardMaskingDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ApproveMaskingDto {
  /** Only when MiMSMS approved a different spelling than the shop asked for */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  sender?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @IsBoolean()
  default_transactional?: boolean;

  @IsOptional()
  @IsBoolean()
  default_promotional?: boolean;
}

export class ReasonDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class OptionalReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class FeeDto {
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  amount_poisha: number;
}

export class OptOutDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone: string;
}

export class ComplianceSettingsDto {
  /** `null` goes back to the platform default (2 a week) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  promo_cap_per_week?: number | null;

  @IsOptional()
  @IsBoolean()
  opt_out_footer?: boolean;
}

export class KeywordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  keyword: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  category: string;
}

export class WindowDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Minutes after midnight, Dhaka time (540 = 09:00) */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  start_minute?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  end_minute?: number;
}

export class MessageLogQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  to?: string;

  @IsOptional()
  @IsEnum(SmsMessageStatus)
  status?: SmsMessageStatus;

  @IsOptional()
  @IsEnum(SmsDeliveryStatus)
  delivery?: SmsDeliveryStatus;

  @IsOptional()
  @IsIn(['T', 'P'])
  type?: 'T' | 'P';

  @IsOptional()
  @IsString()
  @MaxLength(50)
  purpose?: string;

  /** ISO date or date-time; default: 30 days ago */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/)
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/)
  until?: string;

  @IsOptional()
  @Matches(/^\d{1,18}$/)
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  take?: number;

  /** Super-admin only: one shop's log */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  consumerId?: number;
}

export class StatsQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  consumerId?: number;
}

export class OptOutListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  before?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  take?: number;
}
