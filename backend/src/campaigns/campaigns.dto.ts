import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const KINDS = ['ONE_TIME', 'PERIOD', 'RECURRING'] as const;
const TRIGGERS = [
  'AFTER_SALE',
  'DAYS_SINCE_LAST_PURCHASE',
  'DAYS_AFTER_FIRST_PURCHASE',
  'BIRTHDAY',
  'POINTS_REACHED',
  'DUE_REMINDER',
  'ORDER_STATUS',
] as const;

export class TemplateDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsString()
  @MaxLength(1000)
  body: string;
}

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  body?: string;
}

export class SegmentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsObject()
  filter: Record<string, unknown>;
}

export class UpdateSegmentDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsObject()
  filter?: Record<string, unknown>;
}

export class SegmentPreviewDto {
  @IsObject()
  filter: Record<string, unknown>;
}

/** The parts every campaign and automation share */
class MessageFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  body?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  template_id?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  segment_id?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  sender_id?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  promotion_id?: number | null;

  @IsOptional()
  @IsBoolean()
  unique_codes?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  offer_url?: string | null;

  @IsOptional()
  @IsBoolean()
  opt_out_link?: boolean;
}

export class CampaignDto extends MessageFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  /** SMS (default) or EMAIL. Chosen once; a later change is refused. */
  @IsOptional()
  @IsIn(['SMS', 'EMAIL'])
  channel?: 'SMS' | 'EMAIL';

  /** Email only */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string | null;

  @IsOptional()
  @IsIn(KINDS)
  kind?: (typeof KINDS)[number];

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  start_at?: Date | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  end_at?: Date | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  send_minute?: number | null;

  @IsOptional()
  @IsObject()
  recurrence?: Record<string, unknown> | null;
}

export class UpdateCampaignDto extends CampaignDto {
  @IsOptional()
  declare name: string;
}

export class EstimateDto {
  @IsOptional()
  @IsIn(['SMS', 'EMAIL'])
  channel?: 'SMS' | 'EMAIL';

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  body?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  segment_id?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  sender_id?: string | null;

  @IsOptional()
  @IsBoolean()
  opt_out_link?: boolean;
}

export class TestSendDto {
  /** SMS campaign: the shop's own number */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  /** Email campaign: the shop's own address */
  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string;

  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotency_key: string;
}

export class RecipientsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  run_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  status?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  cursor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class AutomationDto extends MessageFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  /** SMS (default) or EMAIL (D-132). Chosen once; a later change is refused. */
  @IsOptional()
  @IsIn(['SMS', 'EMAIL'])
  channel?: 'SMS' | 'EMAIL';

  /** Email only */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string | null;

  @IsIn(TRIGGERS)
  trigger: (typeof TRIGGERS)[number];

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(525_600)
  delay_minutes?: number;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  window_start?: Date | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  window_end?: Date | null;
}

export class UpdateAutomationDto extends AutomationDto {
  @IsOptional()
  declare name: string;

  @IsOptional()
  declare trigger: (typeof TRIGGERS)[number];
}

export class PromoCodeDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsInt()
  @Min(1)
  promotion_id: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  max_redemptions?: number | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expires_at?: Date | null;
}

export class UpdatePromoCodeDto {
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  max_redemptions?: number | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expires_at?: Date | null;
}

export class PromoCodeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  promotion_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class PromoLookupDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  customer_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
}

export class CampaignSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  attribution_days?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  automation_minute?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quiet_start_minute?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quiet_end_minute?: number | null;
}

export class OccurrencesQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^(PENDING|DONE|SKIPPED|FAILED)$/)
  status?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  cursor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
