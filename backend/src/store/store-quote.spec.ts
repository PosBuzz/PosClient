import {
  buildQuote,
  deliveryFee,
  DeliveryRules,
  mergeCartLines,
  money,
  QuoteInputLine,
  spreadPoisha,
  takaText,
  toPoisha,
} from './store-quote';

const rules: DeliveryRules = {
  insideDhaka: 8000,
  outsideDhaka: 13000,
  freeOver: 200000,
  freeOverScope: 'ALL',
};

const line = (over: Partial<QuoteInputLine> = {}): QuoteInputLine => ({
  variantId: 1,
  productId: 10,
  productSlug: 'tee',
  productName: 'Classic Tee',
  variantName: 'M',
  image: null,
  unitPrice: 50000,
  taxPercent: 0,
  taxMethod: 'EXCLUSIVE',
  qty: 1,
  sellable: 10,
  ...over,
});

const quote = (
  over: Partial<Parameters<typeof buildQuote>[0]> = {},
): ReturnType<typeof buildQuote> =>
  buildQuote({
    lines: [line()],
    area: 'INSIDE_DHAKA',
    delivery: rules,
    promo: null,
    ...over,
  });

const texts = (result: ReturnType<typeof buildQuote>) =>
  result.messages.map((message) => message.text);

describe('web cart pricing', () => {
  it('[BE-SQT-001] money is whole poisha inside and a two-decimal string on the wire', () => {
    expect(toPoisha('1250.005')).toBe(125001);
    expect(toPoisha(0.1 + 0.2)).toBe(30);
    expect(toPoisha({ toString: () => '19.99' })).toBe(1999);
    expect(money(125000)).toBe('1250.00');
    expect(money(5)).toBe('0.05');
    expect(takaText(35000)).toBe('৳350');
    expect(takaText(125050)).toBe('৳1,250.50');
    expect(takaText(100000000)).toBe('৳1,000,000');
  });

  it('[BE-SQT-002] a repeated variant is one line, in first-seen order', () => {
    expect(
      mergeCartLines([
        { variant_id: 2, qty: 1 },
        { variant_id: 1, qty: 3 },
        { variant_id: 2, qty: 4 },
      ]),
    ).toEqual([
      { variant_id: 2, qty: 5 },
      { variant_id: 1, qty: 3 },
    ]);
  });

  it('[BE-SQT-003] a discount is split in whole poisha that add up exactly, ties to the first line', () => {
    expect(spreadPoisha(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(spreadPoisha(10, [1, 3])).toEqual([3, 7]);
    expect(spreadPoisha(5, [0, 0])).toEqual([0, 0]);
    expect(spreadPoisha(0, [1, 2])).toEqual([0, 0]);
    // the larger remainder gets the spare poisha even when it comes later
    expect(spreadPoisha(10, [333, 667])).toEqual([3, 7]);
  });

  it('[BE-SQT-004] delivery is the area fee, free at or above the threshold only where the scope matches', () => {
    expect(deliveryFee(199999, 'INSIDE_DHAKA', rules)).toEqual({
      fee: 8000,
      free: false,
    });
    expect(deliveryFee(200000, 'OUTSIDE_DHAKA', rules)).toEqual({
      fee: 0,
      free: true,
    });
    const inside = { ...rules, freeOverScope: 'INSIDE_DHAKA' as const };
    expect(deliveryFee(900000, 'OUTSIDE_DHAKA', inside)).toEqual({
      fee: 13000,
      free: false,
    });
    expect(deliveryFee(900000, 'INSIDE_DHAKA', inside).free).toBe(true);
    expect(
      deliveryFee(900000, 'INSIDE_DHAKA', { ...rules, freeOver: null }),
    ).toEqual({ fee: 8000, free: false });
  });

  it('[BE-SQT-005] totals come from the catalogue price, and exclusive tax is added as at the counter', () => {
    const result = quote({
      lines: [line({ qty: 2, taxPercent: 5 })],
    });
    expect(result.lines[0]).toMatchObject({
      unitPrice: 50000,
      lineTotal: 105000,
      tax: 5000,
      available: true,
      maxQty: 10,
    });
    expect(result).toMatchObject({
      subtotal: 105000,
      tax: 5000,
      delivery: 8000,
      total: 113000,
      canOrder: true,
    });
    expect(texts(result)).toEqual([
      'Item totals include ৳50 tax.',
      'Spend ৳950 more for free delivery.',
    ]);
  });

  it('[BE-SQT-006] inclusive tax changes nothing the visitor pays', () => {
    const result = quote({
      lines: [line({ taxPercent: 15, taxMethod: 'INCLUSIVE' })],
    });
    expect(result.subtotal).toBe(50000);
    expect(result.total).toBe(58000);
    expect(texts(result).join(' ')).not.toContain('tax');
  });

  it.each([
    [0, 1, 0, 'Classic Tee (M) is out of stock.'],
    [2, 3, 2, 'Only 2 left of Classic Tee (M).'],
    [20, 21, 20, 'Only 20 left of Classic Tee (M).'],
    [50, 21, 20, 'You can order up to 20 of Classic Tee (M).'],
  ])(
    '[BE-SQT-007] with %i sellable, asking for %i is refused with max %i',
    (sellable, qty, maxQty, message) => {
      const result = quote({ lines: [line({ sellable, qty })] });
      expect(result.lines[0]).toMatchObject({ available: false, maxQty });
      expect(result.canOrder).toBe(false);
      expect(result.messages[0]).toEqual({
        kind: 'error',
        text: message,
        variant_id: 1,
      });
    },
  );

  it('[BE-SQT-008] one unavailable line stops the order; a variant named like its product is not repeated', () => {
    const result = quote({
      lines: [
        line(),
        line({ variantId: 2, variantName: 'Classic Tee', sellable: 0 }),
      ],
    });
    expect(result.canOrder).toBe(false);
    expect(texts(result)).toContain('Classic Tee is out of stock.');
    expect(quote({ lines: [] }).canOrder).toBe(false);
    expect(texts(quote({ lines: [] }))).toEqual([]);
  });

  it('[BE-SQT-009] a promotion is capped at the subtotal, shared over the lines it matched, and delivery follows the price after it', () => {
    const lines = [
      line({ qty: 3 }),
      line({ variantId: 2, unitPrice: 60000, qty: 1 }),
    ];
    const result = quote({
      lines,
      promo: {
        discount: 30000,
        label: 'Eid offer',
        matchedVariantIds: [1],
        promotionId: 7,
      },
      promoMessages: [
        { kind: 'warning', text: 'That promo code is not valid.' },
      ],
    });
    expect(result.lines.map((row) => row.discount)).toEqual([30000, 0]);
    expect(result).toMatchObject({
      subtotal: 210000,
      discount: 30000,
      discountLabel: 'Eid offer',
      promotionId: 7,
      delivery: 8000,
      total: 188000,
    });
    expect(texts(result)).toEqual([
      'Eid offer: you save ৳300.',
      'That promo code is not valid.',
      'Spend ৳200 more for free delivery.',
    ]);

    const everything = quote({
      lines,
      promo: {
        discount: 999999999,
        label: 'All off',
        matchedVariantIds: [],
        promotionId: 8,
      },
    });
    expect(everything.discount).toBe(210000);
    expect(everything.lines.map((row) => row.discount)).toEqual([
      150000, 60000,
    ]);
    expect(everything.total).toBe(8000);
  });

  it('[BE-SQT-010] no discount means no label or promotion; free delivery is said by the total, not a message', () => {
    const nothing = quote({
      promo: {
        discount: 0,
        label: 'Empty',
        matchedVariantIds: [],
        promotionId: 9,
      },
    });
    expect(nothing).toMatchObject({
      discount: 0,
      discountLabel: null,
      promotionId: null,
    });
    const free = quote({ lines: [line({ qty: 4 })] });
    expect(free).toMatchObject({
      delivery: 0,
      deliveryFree: true,
      total: 200000,
    });
    expect(texts(free)).toEqual([]);
    const outside = quote({
      area: 'OUTSIDE_DHAKA',
      delivery: { ...rules, freeOverScope: 'INSIDE_DHAKA' },
    });
    expect(outside.delivery).toBe(13000);
    expect(texts(outside)).toEqual([]);
  });
  it('[BE-SQT-060] a discount from a typed promo code is named in the message and reported on the quote; one from an automatic offer is not', () => {
    const promo = {
      discount: 10000,
      label: 'Eid offer',
      matchedVariantIds: [1],
      promotionId: 7,
    };
    const coded = quote({ promo: { ...promo, promoCode: 'EID10' } });
    expect(coded).toMatchObject({ promoCode: 'EID10', promotionId: 7 });
    expect(texts(coded)).toContain(
      'Code EID10 applied (Eid offer): you save ৳100.',
    );
    const automatic = quote({ promo });
    expect(automatic.promoCode).toBeNull();
    expect(texts(automatic)).toContain('Eid offer: you save ৳100.');
    expect(quote().promoCode).toBeNull();
  });

  it('[BE-SQT-061] a line sold by weight keeps its step, prices a fraction and does not invent tax from rounding', () => {
    const result = quote({
      lines: [line({ qty: 1.5, unitPrice: 8000, qtyStep: 0.5, sellable: 7.5 })],
    });
    expect(result.lines[0]).toMatchObject({
      qty: 1.5,
      qtyStep: 0.5,
      lineTotal: 12000,
      available: true,
    });
    expect(texts(result).join(' ')).not.toContain('tax');
    expect(quote({ lines: [line()] }).lines[0]).not.toHaveProperty('qtyStep');
    const short = quote({
      lines: [line({ qty: 8, qtyStep: 0.5, sellable: 7.5 })],
    });
    expect(short.lines[0]).toMatchObject({ available: false, maxQty: 7.5 });
    expect(texts(short)).toContain('Only 7.5 left of Classic Tee (M).');
  });
});
