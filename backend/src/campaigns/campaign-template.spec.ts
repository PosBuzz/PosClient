import {
  extractVariables,
  MAX_BODY_LENGTH,
  renderTemplate,
  validateBody,
  withOptOutLine,
} from './campaign-template';
import {
  CODE_PROBLEM_MESSAGE,
  codeProblem,
  generateCode,
  isValidCode,
  normalizeCode,
} from './promo-code';
import { isHttpUrl, offerTarget, shortUrl } from './short-link';

const ctx = { hasOfferUrl: false, hasUniqueCodes: false };

describe('message text', () => {
  it('[BE-CAMP-020] variables are found once each and filled; a missing value is empty and a missing name falls back to a Bangla word', () => {
    const body = 'Hi {customer_name}, {points} points. {points}! {shop_name}';
    expect(extractVariables(body).sort()).toEqual([
      'customer_name',
      'points',
      'shop_name',
    ]);
    expect(
      renderTemplate(body, {
        customer_name: 'Rima',
        points: '120',
        shop_name: 'Flamingo',
      }),
    ).toBe('Hi Rima, 120 points. 120! Flamingo');
    expect(
      renderTemplate('A {customer_name} B {coupon_code} C', {
        customer_name: '  ',
      }),
    ).toBe('A গ্রাহক B  C');
    expect(renderTemplate('{unknown} stays', {})).toBe('{unknown} stays');
  });

  it('[BE-CAMP-021] validation refuses empty text, too long text, unknown variables, and variables the campaign cannot fill', () => {
    expect(validateBody('   ', ctx)).toEqual(['Write the message.']);
    expect(validateBody('x'.repeat(MAX_BODY_LENGTH + 1), ctx)[0]).toContain(
      'at most',
    );
    expect(validateBody('Hello {nope}', ctx)).toEqual([
      '{nope} is not a known variable.',
    ]);
    expect(validateBody('Go {offer_link}', ctx)).toEqual([
      '{offer_link} needs an offer page address.',
    ]);
    expect(
      validateBody('Go {offer_link}', { ...ctx, hasOfferUrl: true }),
    ).toEqual([]);
    expect(validateBody('Code {coupon_code}', ctx)[0]).toContain(
      '{coupon_code} needs',
    );
    expect(
      validateBody('Code {coupon_code}', { ...ctx, hasUniqueCodes: true }),
    ).toEqual([]);
    expect(
      validateBody('Hi {customer_name} {shop_name} {unsubscribe_link}', ctx),
    ).toEqual([]);
  });

  it('[BE-CAMP-022] the opt-out line goes on its own line after the text', () => {
    expect(withOptOutLine('Offer  ', 'http://x/c/abc')).toBe(
      'Offer\nসদস্যতা বাতিল: http://x/c/abc',
    );
  });
});

describe('promo codes', () => {
  it('[BE-CAMP-030] codes are normalised to upper case and must match the stored shape', () => {
    expect(normalizeCode('  eid20 ')).toBe('EID20');
    expect(isValidCode('EID20')).toBe(true);
    expect(isValidCode('EID-K7M2QX')).toBe(true);
    for (const bad of [
      'ab',
      'eid20',
      '-EID',
      'EID 20',
      'A'.repeat(33),
      'EID$',
    ]) {
      expect(isValidCode(bad)).toBe(false);
    }
  });

  it('[BE-CAMP-031] generated codes are valid, use no confusable characters, and differ', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const code = generateCode('eid', 8);
      expect(isValidCode(code)).toBe(true);
      expect(code.startsWith('EID-')).toBe(true);
      expect(code.slice(4)).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      codes.add(code);
    }
    expect(codes.size).toBe(200);
    expect(generateCode('', 6)).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  });

  const base = {
    active: true,
    expires_at: null,
    max_redemptions: null,
    redeemed_count: 0,
    customer_id: null,
    phone: null,
    promotion_active: true,
    promotion_starts_at: new Date('2026-01-01T00:00:00Z'),
    promotion_ends_at: null,
  };
  const now = new Date('2026-06-01T00:00:00Z');

  it('[BE-CAMP-032] a code works only while active, not expired, not used up, its promotion is running, and for the right customer', () => {
    expect(codeProblem(base, now, {})).toBeNull();
    expect(codeProblem({ ...base, active: false }, now, {})).toBe('inactive');
    expect(
      codeProblem(
        { ...base, expires_at: new Date('2026-06-01T00:00:00Z') },
        now,
        {},
      ),
    ).toBe('expired');
    expect(
      codeProblem(
        { ...base, expires_at: new Date('2026-06-01T00:00:01Z') },
        now,
        {},
      ),
    ).toBeNull();
    expect(
      codeProblem({ ...base, max_redemptions: 3, redeemed_count: 3 }, now, {}),
    ).toBe('used_up');
    expect(
      codeProblem({ ...base, max_redemptions: 3, redeemed_count: 2 }, now, {}),
    ).toBeNull();
    expect(codeProblem({ ...base, promotion_active: false }, now, {})).toBe(
      'promotion_inactive',
    );
    expect(
      codeProblem(
        { ...base, promotion_ends_at: new Date('2026-05-31T00:00:00Z') },
        now,
        {},
      ),
    ).toBe('promotion_inactive');
    expect(
      codeProblem(
        { ...base, promotion_starts_at: new Date('2026-06-02T00:00:00Z') },
        now,
        {},
      ),
    ).toBe('promotion_inactive');
    const own = { ...base, customer_id: 7, phone: '8801712345678' };
    expect(codeProblem(own, now, {})).toBe('wrong_customer');
    expect(
      codeProblem(own, now, { customerId: 8, phone: '8801700000000' }),
    ).toBe('wrong_customer');
    expect(codeProblem(own, now, { customerId: 7 })).toBeNull();
    expect(codeProblem(own, now, { phone: '8801712345678' })).toBeNull();
    for (const message of Object.values(CODE_PROBLEM_MESSAGE)) {
      expect(message.length).toBeGreaterThan(10);
    }
  });
});

describe('short links', () => {
  it('[BE-CAMP-040] only http and https addresses are offer pages; the code is added to the address', () => {
    expect(isHttpUrl('https://shop.example/offer')).toBe(true);
    expect(isHttpUrl('http://localhost:3003/')).toBe(true);
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'ftp://x',
      'not a url',
      '',
    ]) {
      expect(isHttpUrl(bad)).toBe(false);
    }
    expect(offerTarget('https://shop.example/offer?x=1', 'EID-ABC')).toBe(
      'https://shop.example/offer?x=1&promo=EID-ABC',
    );
    expect(offerTarget('https://shop.example/offer', null)).toBe(
      'https://shop.example/offer',
    );
    expect(shortUrl('https://shop.posbuzz.com/', 'Ab3dE9xYz1')).toBe(
      'https://shop.posbuzz.com/c/Ab3dE9xYz1',
    );
  });
});
