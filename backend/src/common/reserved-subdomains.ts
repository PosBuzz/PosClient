import { BadRequestException } from '@nestjs/common';

/**
 * The one list of names on our own domains that never resolve to a shop: the apps, the mail and sending hosts
 * (Resend uses `send` and `rsend`), the staging and portfolio sites, and the target shops' own domains point to
 * (`customers`), and `storefront`, the parent name of every shop's website address (`<shop>.storefront.posbuzz.xyz`, D-141:
 * `storefront.posbuzz.xyz` itself is the storefront apex, so no shop may take it). Host parsing (`SubdomainUtilService`) and the admin API (a shop's subdomain on create/update) both read
 * this list. `contracts/fixtures/reserved-subdomains.json` mirrors it for the consumer app and is checked by a test.
 */
export const RESERVED_SUBDOMAINS: readonly string[] = [
  'www',
  'api',
  'admin',
  'app',
  'portfolio',
  'mail',
  'send',
  'rsend',
  'staging',
  'customers',
  'storefront',
];

/** Trim and lowercase, the way a host label is compared */
export function normalizeSubdomainName(value: string): string {
  return value.trim().toLowerCase();
}

export function isReservedSubdomain(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    RESERVED_SUBDOMAINS.includes(normalizeSubdomainName(value))
  );
}

export function reservedSubdomainMessage(value: string): string {
  return `${normalizeSubdomainName(value)} is reserved for PosBuzz and cannot be used as a store address. Choose another.`;
}

/** Throws a readable 400 when the name is reserved; does nothing for anything else (including a missing value) */
export function assertSubdomainNotReserved(value: unknown): void {
  if (isReservedSubdomain(value)) {
    throw new BadRequestException(reservedSubdomainMessage(value as string));
  }
}
