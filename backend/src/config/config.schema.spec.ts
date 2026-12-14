import { ConfigService as NestConfigService } from '@nestjs/config';
import { configValidationSchema } from './config.schema';
import { ConfigService } from './config.service';

const BASE = {
  JWT_SECRET_KEY: 'a-test-secret',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  DB_USERNAME: 'u',
  DB_NAME: 'db',
  FASTAPI_URL: 'http://localhost:9000',
};
const check = (env: Record<string, string>) =>
  configValidationSchema.validate({ ...BASE, ...env }, { allowUnknown: true });
const refused = (env: Record<string, string>) => check(env).error !== undefined;

describe('config: staging switch, capture providers and the fixed code (D-140)', () => {
  it('[BE-CAP-001] {configValidationSchema} (happy-path) on staging both providers can be `capture`, and the fixed code can be 4 to 8 digits', () => {
    for (const code of ['1234', '12345', '123456', '12345678']) {
      const { error, value } = check({
        STAGING_MODE: 'true',
        EMAIL_PROVIDER: 'capture',
        SMS_PROVIDER: 'capture',
        FIXED_OTP_CODE: code,
      });
      expect(error).toBeUndefined();
      expect(value).toMatchObject({
        STAGING_MODE: true,
        EMAIL_PROVIDER: 'capture',
        SMS_PROVIDER: 'capture',
        FIXED_OTP_CODE: code,
      });
    }
  });

  it('[BE-CAP-002] {configValidationSchema} (failure) outside staging `capture` is refused for mail and for SMS, so production can never capture messages', () => {
    expect(refused({ EMAIL_PROVIDER: 'capture' })).toBe(true);
    expect(refused({ SMS_PROVIDER: 'capture' })).toBe(true);
    expect(refused({ STAGING_MODE: 'false', EMAIL_PROVIDER: 'capture' })).toBe(
      true,
    );
    expect(refused({ STAGING_MODE: 'false', SMS_PROVIDER: 'capture' })).toBe(
      true,
    );
  });

  it('[BE-CAP-003] {configValidationSchema} (failure) on staging a real mail or SMS provider is refused, so staging can never send a real message', () => {
    expect(
      refused({
        STAGING_MODE: 'true',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_x',
      }),
    ).toBe(true);
    expect(refused({ STAGING_MODE: 'true', EMAIL_PROVIDER: 'smtp' })).toBe(
      true,
    );
    expect(
      refused({
        STAGING_MODE: 'true',
        SMS_PROVIDER: 'mimsms',
        MIMSMS_USERNAME: 'u',
        MIMSMS_API_KEY: 'k',
      }),
    ).toBe(true);
    // the safe choices stay allowed
    expect(
      refused({
        STAGING_MODE: 'true',
        EMAIL_PROVIDER: 'none',
        SMS_PROVIDER: 'none',
      }),
    ).toBe(false);
  });

  it('[BE-CAP-004] {configValidationSchema} (failure) FIXED_OTP_CODE is refused unless STAGING_MODE is true, and with any live provider it never boots', () => {
    expect(refused({ FIXED_OTP_CODE: '12345' })).toBe(true);
    expect(refused({ STAGING_MODE: 'false', FIXED_OTP_CODE: '12345' })).toBe(
      true,
    );
    // production-like: real providers and a fixed code
    expect(
      refused({
        FIXED_OTP_CODE: '12345',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_x',
        SMS_PROVIDER: 'mimsms',
        MIMSMS_USERNAME: 'u',
        MIMSMS_API_KEY: 'k',
      }),
    ).toBe(true);
    // staging flag with a live provider and a fixed code
    expect(
      refused({
        STAGING_MODE: 'true',
        FIXED_OTP_CODE: '12345',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_x',
      }),
    ).toBe(true);
    expect(
      refused({
        STAGING_MODE: 'true',
        FIXED_OTP_CODE: '12345',
        SMS_PROVIDER: 'mimsms',
        MIMSMS_USERNAME: 'u',
        MIMSMS_API_KEY: 'k',
      }),
    ).toBe(true);
  });

  it('[BE-CAP-005] {configValidationSchema} (failure) the fixed code is digits only, 4 to 8 of them', () => {
    for (const code of ['123', '123456789', 'abcde', '12 45', '12.45']) {
      expect(refused({ STAGING_MODE: 'true', FIXED_OTP_CODE: code })).toBe(
        true,
      );
    }
  });

  it('[BE-CAP-006] {configValidationSchema} (happy-path) with nothing set, and with the real providers on production, nothing changes: no staging mode, no fixed code', () => {
    const none = check({});
    expect(none.error).toBeUndefined();
    expect(none.value).toMatchObject({ STAGING_MODE: false });
    expect(none.value.FIXED_OTP_CODE).toBeUndefined();
    // an empty FIXED_OTP_CODE (an unset line in an env file) is the same as unset, with or without the staging flag
    expect(refused({ FIXED_OTP_CODE: '' })).toBe(false);
    expect(refused({ STAGING_MODE: 'true', FIXED_OTP_CODE: '' })).toBe(false);
    expect(
      refused({
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_x',
        SMS_PROVIDER: 'mimsms',
        MIMSMS_USERNAME: 'u',
        MIMSMS_API_KEY: 'k',
      }),
    ).toBe(false);
  });
});

describe('ConfigService: staging getters (D-140)', () => {
  const service = (env: Record<string, unknown>) =>
    new ConfigService({
      get: (key: string) => env[key],
    } as unknown as NestConfigService);

  it('[BE-CAP-007] (happy-path) the fixed code is only returned on staging, and an empty value is no code', () => {
    expect(
      service({ STAGING_MODE: true, FIXED_OTP_CODE: '12345' }).fixedOtpCode,
    ).toBe('12345');
    expect(
      service({ STAGING_MODE: true, FIXED_OTP_CODE: '' }).fixedOtpCode,
    ).toBeUndefined();
    expect(service({ STAGING_MODE: true }).fixedOtpCode).toBeUndefined();
    // even if a value slipped through, outside staging it is ignored
    expect(
      service({ STAGING_MODE: false, FIXED_OTP_CODE: '12345' }).fixedOtpCode,
    ).toBeUndefined();
    expect(service({ FIXED_OTP_CODE: '12345' }).fixedOtpCode).toBeUndefined();
    expect(service({ STAGING_MODE: true }).stagingMode).toBe(true);
    expect(service({}).stagingMode).toBe(false);
    expect(service({}).emailProvider).toBe('none');
    expect(service({}).smsProvider).toBe('none');
    expect(service({ EMAIL_PROVIDER: 'capture' }).emailProvider).toBe(
      'capture',
    );
    expect(service({ SMS_PROVIDER: 'capture' }).smsProvider).toBe('capture');
  });

  it('[BE-CAP-008] {ConfigService.emailFrom} (happy-path) the default sender is on posbuzz.xyz (D-141), in the schema default and in the service fallback, and EMAIL_FROM overrides both', () => {
    expect(check({}).value).toMatchObject({
      EMAIL_FROM: 'PosBuzz <store@posbuzz.xyz>',
    });
    expect(service({}).emailFrom).toBe('PosBuzz <store@posbuzz.xyz>');
    expect(service({ EMAIL_FROM: 'Shop <hello@example.test>' }).emailFrom).toBe(
      'Shop <hello@example.test>',
    );
  });
});
