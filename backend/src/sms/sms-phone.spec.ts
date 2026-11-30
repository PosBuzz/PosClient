import { normalizeBdMobile } from './sms-phone';

describe('Bangladeshi mobile numbers', () => {
  it.each([
    ['01712345678', '8801712345678'],
    ['8801712345678', '8801712345678'],
    ['+8801712345678', '8801712345678'],
    ['+880 1712-345678', '8801712345678'],
    ['01312345678', '8801312345678'],
    ['(01912) 345678', '8801912345678'],
  ])('[BE-SMS-010] %s becomes %s', (input, expected) => {
    expect(normalizeBdMobile(input)).toBe(expected);
  });

  it.each([
    '',
    'abc',
    '0171234567',
    '017123456789',
    '01212345678',
    '01012345678',
    '+4412345678901',
    '+01712345678',
    '8811712345678',
    '1712345678',
  ])('[BE-SMS-011] %p is refused', (input) => {
    expect(normalizeBdMobile(input)).toBeNull();
  });
});
