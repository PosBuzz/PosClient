import { SmsRateLimiter } from './sms-rate-limiter';

const incr = jest.fn();
const pexpire = jest.fn();
const disconnect = jest.fn();
const on = jest.fn();
let constructed = 0;
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => {
    constructed += 1;
    return { incr, pexpire, disconnect, on };
  }),
}));

const config = (over: Record<string, unknown> = {}) =>
  ({
    smsProviderRatePerSecond: 2,
    redisEnabled: false,
    redisPrefix: 'test',
    redisHost: 'localhost',
    redisPort: 6379,
    redisPassword: '',
    ...over,
  }) as never;

describe('SmsRateLimiter (PLAN 20.2)', () => {
  beforeEach(() => {
    incr.mockReset();
    pexpire.mockReset();
    disconnect.mockReset();
    constructed = 0;
  });

  it('[BE-SMS-320] a limit of 0 means no limit', async () => {
    const limiter = new SmsRateLimiter(config({ smsProviderRatePerSecond: 0 }));
    expect(await limiter.acquire('mock')).toBe(0);
  });

  it('[BE-SMS-321] without Redis the limit is counted in memory per second; over it, the wait is the rest of the second, and a new second starts clean', async () => {
    const limiter = new SmsRateLimiter(config());
    const now = 10_000_250;
    expect(await limiter.acquire('mock', now)).toBe(0);
    expect(await limiter.acquire('mock', now + 10)).toBe(0);
    expect(await limiter.acquire('mock', now + 20)).toBe(730);
    expect(await limiter.acquire('mock', now + 1000)).toBe(0);
    expect(await limiter.acquire('mock')).toBeGreaterThanOrEqual(0);
  });

  it('[BE-SMS-322] with Redis the count is shared: the first call sets an expiry, a call over the limit waits', async () => {
    const limiter = new SmsRateLimiter(config({ redisEnabled: true }));
    incr
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(3);
    expect(await limiter.acquire('mimsms', 5_000_400)).toBe(0);
    expect(pexpire).toHaveBeenCalledTimes(1);
    expect(incr).toHaveBeenCalledWith('test:smsrate:mimsms:5000');
    expect(await limiter.acquire('mimsms', 5_000_410)).toBe(0);
    expect(await limiter.acquire('mimsms', 5_000_420)).toBe(580);
    expect(pexpire).toHaveBeenCalledTimes(1);
    expect(constructed).toBe(1);
  });

  it('[BE-SMS-323] a Redis failure lets the call through, and closing releases the connection', async () => {
    const limiter = new SmsRateLimiter(config({ redisEnabled: true }));
    incr.mockRejectedValueOnce(new Error('down'));
    expect(await limiter.acquire('mimsms', 5_000_400)).toBe(0);
    await limiter.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
    await new SmsRateLimiter(config()).onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
