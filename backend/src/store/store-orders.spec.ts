import { ConfigService } from '../config/config.service';
import {
  phoneForms,
  trackStatusOf,
  WEB_ORDER_FIRST,
} from './store-orders.service';
import { OrderRequestDto, TrackQueryDto } from './store-orders.dto';
import { TurnstileService } from './turnstile.service';
import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';

const configWith = (secret: string, url = 'http://verify.test/x') =>
  ({ turnstileSecret: secret, turnstileVerifyUrl: url }) as ConfigService;

describe('web order helpers', () => {
  it('[BE-SORD-U01] the customer sees five statuses: Processing and Ready read Confirmed, Returned reads Cancelled', () => {
    expect(
      [
        'PENDING',
        null,
        'CONFIRMED',
        'PROCESSING',
        'READY',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'CANCELLED',
        'RETURNED',
      ].map(trackStatusOf),
    ).toEqual([
      'PLACED',
      'PLACED',
      'CONFIRMED',
      'CONFIRMED',
      'CONFIRMED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'CANCELLED',
    ]);
  });

  it('[BE-SORD-U02] a stored phone may be 01…, 8801… or +8801…; web numbers start at W-1001', () => {
    expect(phoneForms('01712345678')).toEqual([
      '01712345678',
      '8801712345678',
      '+8801712345678',
    ]);
    expect(WEB_ORDER_FIRST).toBe(1001);
  });

  it('[BE-SORD-U03] the order DTO takes only its documented fields and a 16 to 64 character key', () => {
    const base = {
      idempotency_key: 'abcdefghijklmnop',
      items: [{ variant_id: 1, qty: 1 }],
      customer: { name: 'A', phone: '01712345678' },
      address: { line: 'Road 5, Dhaka', area: 'INSIDE_DHAKA' },
      payment_method: 'COD',
      consent: { terms: true },
    };
    const errors = (o: object) =>
      validateSync(plainToInstance(OrderRequestDto, o), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
    expect(errors(base)).toEqual([]);
    expect(errors({ ...base, idempotency_key: 'short' })).not.toEqual([]);
    expect(errors({ ...base, idempotency_key: 'a'.repeat(65) })).not.toEqual(
      [],
    );
    expect(errors({ ...base, total: '1' })).not.toEqual([]);
    expect(errors({ ...base, consent: { terms: false } })).not.toEqual([]);
    expect(
      validateSync(
        plainToInstance(TrackQueryDto, { order: 'W-1', phone: '0' }),
      ),
    ).toEqual([]);
  });
});

describe('Turnstile adapter', () => {
  afterEach(() => jest.restoreAllMocks());

  it('[BE-SORD-U10] {TurnstileService.verify} (happy-path) off while no secret is set: every order passes without a token', async () => {
    const spy = jest.spyOn(global, 'fetch');
    const service = new TurnstileService(configWith(''));
    expect(service.enabled).toBe(false);
    expect(await service.verify(undefined, '1.2.3.4')).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('[BE-SORD-U11] {TurnstileService.verify} (failure) on: only a verifier answer of success true passes; a refusal, an error status, junk and an outage fail closed', async () => {
    const service = new TurnstileService(configWith('secret-value'));
    const answer = (body: unknown, status = 200) =>
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
    answer({ success: true });
    expect(await service.verify('tok', '1.2.3.4')).toBe(true);
    answer({ success: false });
    expect(await service.verify('tok', '1.2.3.4')).toBe(false);
    answer({ success: 'true' });
    expect(await service.verify('tok', '1.2.3.4')).toBe(false);
    answer({ success: true }, 500);
    expect(await service.verify('tok', '1.2.3.4')).toBe(false);
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('down'));
    expect(await service.verify('tok', '1.2.3.4')).toBe(false);
    expect(await service.verify(undefined, '1.2.3.4')).toBe(false);
    expect(await service.verify('x'.repeat(2049), '1.2.3.4')).toBe(false);
  });
});
