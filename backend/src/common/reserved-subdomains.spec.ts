import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  RESERVED_SUBDOMAINS,
  assertSubdomainNotReserved,
  isReservedSubdomain,
  reservedSubdomainMessage,
} from './reserved-subdomains';
import { SubdomainUtilService } from './services/subdomain-util.service';

describe('reserved subdomains', () => {
  it('[BE-RSV-001] {RESERVED_SUBDOMAINS} the list is the shared contract list and the one host parsing uses', () => {
    const contract: string[] = JSON.parse(
      readFileSync(
        resolve(
          __dirname,
          '../../../contracts/fixtures/reserved-subdomains.json',
        ),
        'utf8',
      ),
    );
    expect([...RESERVED_SUBDOMAINS].sort()).toEqual([...contract].sort());
    expect(new SubdomainUtilService().getExcludedSubdomains()).toEqual([
      ...RESERVED_SUBDOMAINS,
    ]);
  });

  it.each([
    'api',
    'API',
    '  Api  ',
    'www\t',
    'RSEND',
    'customers',
    'storefront',
    'Storefront',
  ])(
    '[BE-RSV-002] {isReservedSubdomain} %j is reserved whatever its case or spaces',
    (name) => {
      expect(isReservedSubdomain(name)).toBe(true);
    },
  );

  it.each(['acme', 'apis', 'my-api', 'api2', '', '   ', undefined, null, 5])(
    '[BE-RSV-003] {isReservedSubdomain} %j is not reserved',
    (name) => {
      expect(isReservedSubdomain(name)).toBe(false);
    },
  );

  it('[BE-RSV-004] {assertSubdomainNotReserved} refuses with a plain 400 naming the cleaned-up word, and lets other names and a missing value through', () => {
    let error: unknown;
    try {
      assertSubdomainNotReserved('  API ');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      statusCode: 400,
      message:
        'api is reserved for PosBuzz and cannot be used as a store address. Choose another.',
    });
    expect(reservedSubdomainMessage('Admin')).toBe(
      'admin is reserved for PosBuzz and cannot be used as a store address. Choose another.',
    );
    expect(() => assertSubdomainNotReserved('acme')).not.toThrow();
    expect(() => assertSubdomainNotReserved(undefined)).not.toThrow();
  });
});
