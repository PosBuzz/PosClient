import { generateInvoiceToken } from '../invoice/invoice-token';

/** 10 base62 characters is about 60 bits: short in an SMS, and a click on a guess only counts a click or shows an unsubscribe page that asks first */
export const SHORT_TOKEN_LENGTH = 10;
/** A short link keeps working this long after it was made */
export const SHORT_LINK_VALID_DAYS = 365;

export const generateShortToken = () =>
  generateInvoiceToken(SHORT_TOKEN_LENGTH);

export const isPlausibleShortToken = (value: string) =>
  /^[0-9A-Za-z]{6,32}$/.test(value);

export const shortUrl = (baseUrl: string, token: string) =>
  `${baseUrl.replace(/\/+$/, '')}/c/${token}`;

/** Only http(s) addresses can be offer pages: no `javascript:`, no `data:` */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** The offer page address with the customer's code added, when there is one */
export function offerTarget(url: string, code: string | null): string {
  if (!code) return url;
  const target = new URL(url);
  target.searchParams.set('promo', code);
  return target.toString();
}
