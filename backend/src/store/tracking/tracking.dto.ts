import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
} from 'class-validator';

const PIXEL = 'The Pixel ID is the number from Events Manager (5 to 20 digits)';
const TOKEN =
  'Paste the whole access token from Events Manager (no spaces, up to 512 characters)';
const TEST_CODE =
  'The test event code looks like TEST12345 (letters and numbers)';
const GA4 = 'The Measurement ID looks like G-ABC1234567';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** An emptied box means "remove" */
const emptied = ({ value }: { value: unknown }) => {
  const text = trimmed({ value });
  return text === '' ? null : text;
};

/** `PATCH /consumer/store/tracking`: only the fields sent are changed */
export class UpdateTrackingDto {
  @IsOptional()
  @IsBoolean({ message: 'The Meta switch must be on or off' })
  meta_enabled?: boolean;

  @Transform(emptied)
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString({ message: PIXEL })
  @Matches(/^[0-9]{5,20}$/, { message: PIXEL })
  meta_pixel_id?: string | null;

  /** Write-only. Left out or blank keeps the saved token */
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : trimmed({ value })))
  @IsString({ message: TOKEN })
  @Matches(/^[A-Za-z0-9_|.-]{20,512}$/, { message: TOKEN })
  capi_token?: string;

  @IsOptional()
  @IsBoolean({ message: 'Removing the token must be yes or no' })
  remove_capi_token?: boolean;

  @Transform(emptied)
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString({ message: TEST_CODE })
  @Matches(/^[A-Za-z0-9_-]{2,40}$/, { message: TEST_CODE })
  meta_test_event_code?: string | null;

  @IsOptional()
  @IsBoolean({ message: 'The Google Analytics switch must be on or off' })
  ga4_enabled?: boolean;

  @Transform(({ value }) => {
    const text = emptied({ value });
    return typeof text === 'string' ? text.toUpperCase() : text;
  })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString({ message: GA4 })
  @Matches(/^G-[A-Z0-9]{4,20}$/, { message: GA4 })
  ga4_measurement_id?: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE = 'Choose the dates as YYYY-MM-DD';

export class CampaignReportQueryDto {
  @IsString({ message: DATE })
  @Matches(DAY, { message: DATE })
  from!: string;

  @IsString({ message: DATE })
  @Matches(DAY, { message: DATE })
  to!: string;

  @IsOptional()
  @IsIn(['campaign', 'source'], { message: 'Group by campaign or source' })
  group_by?: 'campaign' | 'source';
}
