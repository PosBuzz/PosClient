import { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentSettingsController } from './payments/payments.controllers';
import { verifyStoreSignature } from './store-host';
import { StorefrontRevalidateInterceptor } from './storefront-revalidate.interceptor';
import { StorefrontRevalidateService } from './storefront-revalidate.service';

const SECRET = 'test-store-internal-secret-0123456789';

function service(url: string) {
  const findMany = jest
    .fn()
    .mockResolvedValue([{ hostname: 'demo.localhost' }]);
  return {
    findMany,
    service: new StorefrontRevalidateService(
      { storeDomain: { findMany } } as unknown as PrismaService,
      {
        storefrontInternalUrl: url,
        storeInternalSecret: SECRET,
      } as unknown as ConfigService,
    ),
  };
}

describe('telling the storefront to forget a shop', () => {
  let calls: { url: string; headers: Record<string, string> }[];
  const original = global.fetch;
  beforeEach(() => {
    calls = [];
    global.fetch = jest.fn((url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return Promise.resolve({ ok: true, status: 200 });
    }) as unknown as typeof fetch;
  });
  afterAll(() => {
    global.fetch = original;
  });

  it('[BE-SREV-001] {StorefrontRevalidateService.trigger} (happy-path) sends one signed call for each of the shop’s addresses, including one it just removed', async () => {
    const { service: revalidate } = service('http://storefront:3000');
    await revalidate.trigger(7, ['www.gone.com']);
    expect(calls.map((c) => c.url)).toEqual([
      'http://storefront:3000/api/revalidate',
      'http://storefront:3000/api/revalidate',
    ]);
    expect(calls.map((c) => c.headers['x-store-host'])).toEqual([
      'demo.localhost',
      'www.gone.com',
    ]);
    for (const { headers } of calls) {
      expect(
        verifyStoreSignature(
          {
            host: headers['x-store-host'],
            timestamp: headers['x-store-timestamp'],
            signature: headers['x-store-signature'],
          },
          SECRET,
          Math.floor(Date.now() / 1000),
        ).valid,
      ).toBe(true);
    }
  });

  it('[BE-SREV-002] {StorefrontRevalidateService.trigger} (failure) does nothing without the storefront’s address, and a storefront that is down never fails the change', async () => {
    const off = service('');
    await off.service.trigger(7);
    expect(off.findMany).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);

    global.fetch = jest.fn(() => Promise.reject(new Error('refused')));
    await expect(
      service('http://storefront:3000').service.trigger(7),
    ).resolves.toBeUndefined();
  });

  it('[BE-SREV-003] runs after a change that succeeded, never after a read or a refused change', async () => {
    const trigger = jest.fn().mockResolvedValue(undefined);
    const interceptor = new StorefrontRevalidateInterceptor({
      trigger,
    } as unknown as StorefrontRevalidateService);
    const context = (method: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ method, user: { consumer_id: 7 } }),
        }),
      }) as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(context('GET'), { handle: () => of(1) }),
    );
    await expect(
      lastValueFrom(
        interceptor.intercept(context('PUT'), {
          handle: () => throwError(() => new Error('refused')),
        }),
      ),
    ).rejects.toThrow('refused');
    expect(trigger).not.toHaveBeenCalled();
    await lastValueFrom(
      interceptor.intercept(context('PUT'), { handle: () => of(1) }),
    );
    expect(trigger).toHaveBeenCalledWith(7);
  });

  // What the checkout offers comes from these settings, so a gateway switched On or Off must show on the website at once
  it('[BE-SREV-004] changes on the Payments screen clear the storefront cache too', () => {
    expect(
      Reflect.getMetadata('__interceptors__', PaymentSettingsController),
    ).toContain(StorefrontRevalidateInterceptor);
  });
});
