import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  StoreRate,
  StoreRateLimitGuard,
  StoreRateRule,
  visitorAddress,
} from './store-rate-limit.guard';
import { StoreRateLimiter } from './store-rate-limiter';

describe('store rate limits', () => {
  it('[BE-SRL-001] a window allows exactly the limit, says how long to wait, and opens again', () => {
    const limiter = new StoreRateLimiter(60_000);
    expect(limiter.hit('a', 2, 1_000)).toEqual({ allowed: true });
    expect(limiter.hit('a', 2, 2_000)).toEqual({ allowed: true });
    expect(limiter.hit('a', 2, 31_500)).toEqual({
      allowed: false,
      retryAfter: 30,
    });
    expect(limiter.hit('b', 2, 31_500)).toEqual({ allowed: true });
    expect(limiter.hit('a', 2, 61_000)).toEqual({ allowed: true });
  });

  it('[BE-SRL-002] expired windows are forgotten, so the memory holds only recent callers', () => {
    const limiter = new StoreRateLimiter(1_000);
    for (let i = 0; i < 100; i++) limiter.hit(`ip${i}`, 5, 0);
    expect(limiter.size).toBe(100);
    limiter.hit('late', 5, 5_000);
    expect(limiter.size).toBe(1);
  });

  it('[BE-SRL-008] a window is one minute unless told otherwise, closes to the millisecond, and is swept on time', () => {
    const limiter = new StoreRateLimiter();
    expect(limiter.hit('a', 1, 0)).toEqual({ allowed: true });
    expect(limiter.hit('b', 1, 30_000)).toEqual({ allowed: true });
    expect(limiter.hit('a', 1, 59_999)).toEqual({
      allowed: false,
      retryAfter: 1,
    });
    expect(limiter.size).toBe(2);
    // the minute is over: a's window is dropped by the sweep, b's is still open
    expect(limiter.hit('a', 1, 60_000)).toEqual({ allowed: true });
    expect(limiter.size).toBe(2);
    expect(limiter.hit('b', 1, 60_000)).toEqual({
      allowed: false,
      retryAfter: 30,
    });
    // between sweeps an ended window still opens again for its own caller
    expect(limiter.hit('b', 1, 90_000)).toEqual({ allowed: true });
    expect(limiter.hit('c', 1, 200_000)).toEqual({ allowed: true });
    expect(limiter.size).toBe(1);
  });

  const request = (forwarded?: string, ip?: string) =>
    ({
      get: (name: string) =>
        name === 'x-forwarded-for' ? forwarded : undefined,
      ip,
    }) as never;

  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['203.0.113.9, 10.0.0.1', '203.0.113.9'],
    ['2001:db8::1', '2001:db8::1'],
    ['not-an-address', '10.1.1.1'],
    ['', '10.1.1.1'],
    [undefined, '10.1.1.1'],
  ])(
    '[BE-SRL-003] the visitor of X-Forwarded-For "%s" is %s',
    (forwarded, expected) => {
      expect(visitorAddress(request(forwarded, '10.1.1.1'))).toBe(expected);
    },
  );

  it('[BE-SRL-004] a caller with no address at all shares one bucket', () => {
    expect(visitorAddress(request())).toBe('unknown');
  });

  const run = (rule: StoreRateRule | undefined) => {
    // A stand-in route handler, with the rule the decorator would put on a real one
    const handler = () => undefined;
    if (rule) {
      StoreRate(rule)({}, 'handler', { value: handler });
    }
    const guard = new StoreRateLimitGuard(
      new Reflector(),
      new StoreRateLimiter(),
    );
    const headers: Record<string, string> = {};
    const call = (visitor: string) =>
      guard.canActivate({
        getHandler: () => handler,
        switchToHttp: () => ({
          getRequest: () => request(visitor),
          getResponse: () => ({
            setHeader: (name: string, value: string) => (headers[name] = value),
          }),
        }),
      } as never);
    return { call, headers };
  };

  const refusal = (action: () => unknown) => {
    try {
      action();
    } catch (error) {
      return error as HttpException;
    }
    throw new Error('expected a refusal');
  };

  it('[BE-SRL-005] over the visitor limit is a readable 429 with Retry-After, and other visitors go on', () => {
    const { call, headers } = run({ name: 'q', perVisitor: 2, perShop: 100 });
    expect(call('198.51.100.1')).toBe(true);
    expect(call('198.51.100.1')).toBe(true);
    const error = refusal(() => call('198.51.100.1'));
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toEqual({
      statusCode: 429,
      message: 'Too many requests. Please wait a moment and try again.',
      error: 'Too Many Requests',
    });
    expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
    expect(Number(headers['Retry-After'])).toBeLessThanOrEqual(60);
    expect(call('198.51.100.2')).toBe(true);
  });

  it('[BE-SRL-006] the shop limit holds across visitors, and a refused visitor does not use it up', () => {
    const { call } = run({ name: 'q', perVisitor: 1, perShop: 2 });
    expect(call('198.51.100.1')).toBe(true);
    for (let i = 0; i < 5; i++) refusal(() => call('198.51.100.1'));
    expect(call('198.51.100.2')).toBe(true);
    expect(refusal(() => call('198.51.100.3')).getStatus()).toBe(429);
  });

  it('[BE-SRL-007] a shop-only rule ignores who the visitor is, and a route with no rule is not limited', () => {
    const shop = run({ name: 'r', perShop: 1 });
    expect(shop.call('198.51.100.1')).toBe(true);
    expect(refusal(() => shop.call('198.51.100.2')).getStatus()).toBe(429);
    const open = run(undefined);
    for (let i = 0; i < 50; i++) expect(open.call('x')).toBe(true);
  });
});
