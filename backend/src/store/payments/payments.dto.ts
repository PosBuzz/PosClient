import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
// eslint-disable-next-line no-control-regex
const PRINTABLE = /^[^\u0000-\u001f\u007f]*$/;

export const GATEWAY_SLUGS = ['sslcommerz', 'bkash'] as const;
export type GatewaySlug = (typeof GATEWAY_SLUGS)[number];

export class UpdateGatewayDto {
  @IsOptional()
  @IsIn(['SANDBOX', 'LIVE'], { message: 'Mode must be Sandbox or Live' })
  mode?: 'SANDBOX' | 'LIVE';

  @IsOptional()
  @IsBoolean({ message: 'On/Off must be yes or no' })
  enabled?: boolean;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(60, { message: 'The name can be up to 60 characters' })
  @Matches(PRINTABLE, {
    message: 'The name has a character that is not allowed',
  })
  display_name?: string | null;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500, { message: 'The instructions can be up to 500 characters' })
  @Matches(PRINTABLE, {
    message: 'The instructions have a character that is not allowed',
  })
  instructions?: string | null;
}

export class SaveCredentialsDto {
  @IsOptional()
  @IsIn(['SANDBOX', 'LIVE'], { message: 'Mode must be Sandbox or Live' })
  mode?: 'SANDBOX' | 'LIVE';

  @IsObject({ message: 'Send the credential fields' })
  fields!: Record<string, string>;
}

export class UpdateManualDto {
  @IsOptional()
  @IsBoolean({ message: 'On/Off must be yes or no' })
  enabled?: boolean;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Matches(/^(\+?88)?01[3-9]\d{8}$/, {
    message: 'Enter a Bangladesh mobile number, like 01712345678',
  })
  account_number?: string | null;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500, { message: 'The instructions can be up to 500 characters' })
  @Matches(PRINTABLE, {
    message: 'The instructions have a character that is not allowed',
  })
  instructions?: string | null;
}

export class SupportAccessDto {
  @IsInt({ message: 'Hours must be a whole number' })
  @Min(1, { message: 'Allow at least 1 hour' })
  @Max(24, { message: 'Allow at most 24 hours' })
  hours!: number;
}

export class VerifyManualDto {
  @IsOptional()
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Enter the amount you received' },
  )
  @Min(0.01, { message: 'Enter the amount you received' })
  amount?: number;
}

export class RefundDto {
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter the amount to refund' })
  @Min(0.01, { message: 'Enter the amount to refund' })
  amount!: number;
}

/** `POST /public/store/payments/start` */
export class StartPaymentDto {
  @Transform(trimmed)
  @IsString({ message: 'That value is not valid' })
  @MaxLength(20, { message: 'That value is not valid' })
  order!: string;

  @Transform(trimmed)
  @IsString({ message: 'That value is not valid' })
  @MaxLength(20, { message: 'That value is not valid' })
  phone!: string;

  @IsIn(GATEWAY_SLUGS, { message: 'That payment method is not available' })
  gateway!: GatewaySlug;
}

/** `POST /public/store/payments/return`: what the customer's browser carried back from the gateway (a hint only) */
export class PaymentReturnDto {
  @IsIn(GATEWAY_SLUGS, { message: 'That payment method is not available' })
  gateway!: GatewaySlug;

  @IsString({ message: 'That value is not valid' })
  @Matches(/^pa_[0-9a-f]{24}$/, { message: 'That value is not valid' })
  attempt!: string;

  @IsObject({ message: 'That value is not valid' })
  params!: Record<string, string>;
}
