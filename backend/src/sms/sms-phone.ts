/**
 * Bangladeshi mobile numbers only, in the form MiMSMS takes: `8801[3-9]XXXXXXXX` (13 digits, PLAN section 22.4).
 * International numbers are refused. Returns null for anything that is not a Bangladeshi mobile.
 */
export function normalizeBdMobile(input: string): string | null {
  const digits = input.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(digits)) return null;
  const plus = digits.startsWith('+');
  const bare = plus ? digits.slice(1) : digits;
  let national: string;
  if (/^8801\d{9}$/.test(bare)) national = bare.slice(2);
  else if (!plus && /^01\d{9}$/.test(bare)) national = bare;
  else return null;
  return /^01[3-9]\d{8}$/.test(national) ? `88${national}` : null;
}
