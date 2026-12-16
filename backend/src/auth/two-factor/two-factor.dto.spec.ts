import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CODE_PATTERN } from './two-factor.dto';

const ID = '3f2b8a6e-9d1c-4f6a-8c1e-0a5b7d9e2c44';
const ORIGINAL = { ...process.env };

/** Loads the DTO fresh, the way the app does at start, with these environment values */
async function dtoWith(env: Record<string, string | undefined>) {
  process.env = { ...ORIGINAL };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  let loaded: typeof import('./two-factor.dto') | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('./two-factor.dto');
  });
  return loaded!;
}
const errorsOf = async (dto: typeof import('./two-factor.dto'), code: string) =>
  (
    await validate(
      plainToInstance(dto.ChallengeCodeDto, { challengeId: ID, code }),
    )
  ).flatMap((e) => Object.values(e.constraints ?? {}));

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('two-step code DTO (D-140)', () => {
  it('[BE-OTP-001] {CODE_PATTERN} (happy-path) with no fixed code it is exactly six digits, as before', async () => {
    const dto = await dtoWith({
      STAGING_MODE: undefined,
      FIXED_OTP_CODE: undefined,
    });
    expect(await errorsOf(dto, '123456')).toEqual([]);
    for (const bad of ['12345', '1234567', 'abcdef', '12345a', '']) {
      expect(await errorsOf(dto, bad)).toEqual(['The code is 6 digits.']);
    }
    expect(CODE_PATTERN(undefined).source).toBe('^\\d{6}$');
  });

  it('[BE-OTP-002] {CODE_PATTERN} (happy-path) on staging the fixed code is accepted as well as six digits, and nothing else is', async () => {
    const dto = await dtoWith({
      STAGING_MODE: 'true',
      FIXED_OTP_CODE: '12345',
    });
    expect(await errorsOf(dto, '12345')).toEqual([]);
    expect(await errorsOf(dto, '654321')).toEqual([]);
    for (const bad of ['12346', '1234', '123456 ', '1234567']) {
      expect(await errorsOf(dto, bad)).toEqual(['The code is 6 digits.']);
    }
  });

  it('[BE-OTP-003] {CODE_PATTERN} (failure) a fixed code without the staging flag, or one that is not 4 to 8 digits, is ignored: it cannot widen what production accepts', async () => {
    const off = await dtoWith({
      STAGING_MODE: undefined,
      FIXED_OTP_CODE: '12345',
    });
    expect(await errorsOf(off, '12345')).toEqual(['The code is 6 digits.']);
    const falseFlag = await dtoWith({
      STAGING_MODE: 'false',
      FIXED_OTP_CODE: '12345',
    });
    expect(await errorsOf(falseFlag, '12345')).toEqual([
      'The code is 6 digits.',
    ]);
    // a value that is not digits could otherwise become a regex that matches anything, even on staging
    process.env.STAGING_MODE = 'true';
    expect(CODE_PATTERN('.*').source).toBe('^\\d{6}$');
    expect(CODE_PATTERN('12|').source).toBe('^\\d{6}$');
    expect(CODE_PATTERN('123').source).toBe('^\\d{6}$');
  });
});
