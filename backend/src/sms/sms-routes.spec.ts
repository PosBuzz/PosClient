import {
  MAX_BALANCE_POISHA,
  SMS_ROUTES,
  formatTaka,
  queueFor,
  routeFor,
} from './sms-routes';

describe('SMS routes', () => {
  it('[BE-SMS-020] the route follows sender kind and message type, and promotional never uses the transactional queue', () => {
    expect(routeFor(true, 'T')).toBe('MASKED_TRANSACTIONAL');
    expect(routeFor(true, 'P')).toBe('MASKED_PROMOTIONAL');
    expect(routeFor(false, 'T')).toBe('NONMASKED_TRANSACTIONAL');
    expect(routeFor(false, 'P')).toBe('NONMASKED_PROMOTIONAL');
    expect(SMS_ROUTES).toHaveLength(4);
    expect(queueFor('T')).toBe('sms.transactional');
    expect(queueFor('P')).toBe('sms.promotional');
  });

  it('[BE-SMS-021] taka text keeps two decimals and signs', () => {
    expect(formatTaka(3125)).toBe('৳31.25');
    expect(formatTaka(5)).toBe('৳0.05');
    expect(formatTaka(-250)).toBe('-৳2.50');
    expect(MAX_BALANCE_POISHA).toBeLessThan(2 ** 31);
  });
});
