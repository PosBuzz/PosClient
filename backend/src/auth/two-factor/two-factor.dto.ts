import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';

/**
 * A sign-in code is 6 digits. On staging only (FIXED_OTP_CODE, D-140) the fixed code is accepted too, whatever its length. The
 * config schema refuses FIXED_OTP_CODE outside staging, and the value is read once, when the app starts; with it unset this is
 * exactly /^\d{6}$/ with the same message.
 */
export const CODE_PATTERN = (
  fixed: string | undefined = process.env.FIXED_OTP_CODE,
) =>
  /^true$/i.test(process.env.STAGING_MODE ?? '') &&
  fixed &&
  /^\d{4,8}$/.test(fixed)
    ? new RegExp(`^(\\d{6}|${fixed})$`)
    : /^\d{6}$/;

export class ChallengeCodeDto {
  @IsUUID()
  challengeId: string;

  @Matches(CODE_PATTERN(), { message: 'The code is 6 digits.' })
  code: string;
}

export class ResendCodeDto {
  @IsUUID()
  challengeId: string;
}

export class SetTwoFactorDto extends ChallengeCodeDto {
  @IsBoolean()
  enabled: boolean;

  @IsString()
  password: string;
}

export class ResetUserTwoFactorDto {
  /** A corrected email address, when the old one cannot receive mail */
  @IsOptional()
  @IsEmail()
  email?: string;

  /** Also switch the user's own two-step setting off */
  @IsOptional()
  @IsBoolean()
  disable?: boolean;
}

export class SecuritySettingsDto {
  @IsBoolean()
  force_admin_two_factor: boolean;
}
