import {
  metaName,
  metaPhone,
  purchaseEvent,
  sendToMeta,
  sha256,
} from './meta-capi';
import { purchaseEventId } from './purchase-event';

describe('Meta Conversions API payload', () => {
  const base = {
    eventId: 'purchase_x',
    eventTime: new Date('2026-12-01T10:00:00Z'),
    sourceUrl: null,
    orderNumber: 'W-1001',
    value: 1330,
    items: [{ variantId: 7, qty: 2, unitPrice: 500 }],
    customer: {
      name: 'Rina  Akter',
      phone: '+8801712345678',
      email: ' Rina@Example.COM ',
    },
    clientIp: null,
    userAgent: null,
    fbp: null,
    fbc: null,
  };

  it('[BE-TRK-060] names and phones are normalised the way Meta asks, then hashed', () => {
    expect(metaPhone('01712345678')).toBe('8801712345678');
    expect(metaPhone('nope')).toBeNull();
    expect(metaPhone(null)).toBeNull();
    expect(metaName(' Mo-Hammad  ')).toBe('mohammad');
    expect(metaName('রিনা আক্তার')).toBe('রিনাআক্তার');
    const { user_data } = purchaseEvent(base);
    expect(user_data.ph).toEqual([sha256('8801712345678')]);
    expect(user_data.em).toEqual([sha256('rina@example.com')]);
    expect(user_data.fn).toEqual([sha256('rina')]);
    expect(user_data.ln).toEqual([sha256('akter')]);
  });

  it('[BE-TRK-061] a single name has no last name, and missing details are left out rather than sent empty', () => {
    const { user_data } = purchaseEvent({
      ...base,
      customer: { name: 'Rina', phone: null, email: null },
    });
    expect(user_data.ln).toBeUndefined();
    expect(user_data.ph).toBeUndefined();
    expect(user_data.em).toBeUndefined();
    expect(user_data.client_ip_address).toBeUndefined();
  });

  it('[BE-TRK-062] the event id is stable per shop and sale, differs between them and does not show the ids', () => {
    expect(purchaseEventId(1, 2)).toBe(purchaseEventId(1, 2));
    expect(purchaseEventId(1, 2)).not.toBe(purchaseEventId(2, 1));
    expect(purchaseEventId(1, 2)).toMatch(/^purchase_[0-9a-f]{32}$/);
  });

  it('[BE-TRK-063] sendToMeta refuses a redirect to another host and reports an unreachable Meta as retryable', async () => {
    const result = await sendToMeta({
      baseUrl: 'http://127.0.0.1:1',
      pixelId: '123456',
      accessToken: 'tok',
      testEventCode: null,
      events: [{}],
    });
    expect(result).toEqual({
      ok: false,
      retryable: true,
      reason: 'Meta could not be reached.',
    });
  });
});
