import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';

export class ChallengeCodeDto {
  @IsUUID()
  challengeId: string;

  @Matches(/^\d{6}$/, { message: 'The code is 6 digits.' })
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
