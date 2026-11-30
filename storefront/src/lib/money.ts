/** Money arrives as a two-decimal string. It is only formatted here, never turned into a float or added up. */
export function formatMoney(amount: string | number): string {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!match) return `৳${amount}`;
  const [, sign, whole, fraction = ''] = match;
  // Bangladeshi grouping: the last three digits, then pairs (12,34,567)
  const head = whole.slice(0, -3);
  const grouped = head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}` : whole;
  const paisa = fraction.padEnd(2, '0');
  return `${sign}৳${grouped}${paisa === '00' ? '' : `.${paisa}`}`;
}

export const priceRange = (from: string, to: string) => (from === to ? formatMoney(from) : `${formatMoney(from)} – ${formatMoney(to)}`);

export const isZero = (amount: string) => /^-?0+(\.0+)?$/.test(amount);
