import {
  decodeCursor,
  encodeCursor,
  isSlugText,
  likePattern,
} from './store-catalog.service';

const raw = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('catalogue cursors and search text', () => {
  const newest = {
    s: 'newest' as const,
    t: '2026-01-02T03:04:05.006Z',
    id: 7,
  };
  const price = { s: 'price_asc' as const, p: '120.50', id: 7 };

  it('[BE-SCUR-001] a cursor reads back for the sort it came from', () => {
    expect(decodeCursor(encodeCursor(newest), 'newest')).toEqual(newest);
    expect(decodeCursor(encodeCursor(price), 'price_asc')).toEqual(price);
  });

  it.each([
    ['not base64 json', 'newest', '%%%'],
    ['null', 'newest', raw(null)],
    ['another sort', 'price_desc', raw(price)],
    ['a loose date', 'newest', raw({ ...newest, t: '2026' })],
    [
      'an impossible date',
      'newest',
      raw({ ...newest, t: '2026-02-30T00:00:00.000Z' }),
    ],
    [
      'a date out of range',
      'newest',
      raw({ ...newest, t: '+275760-01-01T00:00:00.000Z' }),
    ],
    ['no date', 'newest', raw({ s: 'newest', id: 1 })],
    ['a text id', 'newest', raw({ ...newest, id: '7' })],
    ['a zero id', 'newest', raw({ ...newest, id: 0 })],
    ['an id past int', 'newest', raw({ ...newest, id: 2147483648 })],
    ['SQL in a price', 'price_asc', raw({ ...price, p: '1); DROP' })],
    ['a huge price', 'price_asc', raw({ ...price, p: '123456789' })],
    ['a numeric price', 'price_asc', raw({ ...price, p: 5 })],
  ] as const)('[BE-SCUR-002] %s is a plain 400', (_name, sort, cursor) => {
    expect(() => decodeCursor(cursor, sort)).toThrow(
      'That page link is not valid.',
    );
  });

  it('[BE-SCUR-003] what a visitor types is matched literally', () => {
    expect(likePattern('50%_off\\now')).toBe('%50\\%\\_off\\\\now%');
  });

  it('[BE-SCUR-004] a slug the database cannot compare is not a slug', () => {
    expect(isSlugText('টি-শার্ট')).toBe(true);
    expect(isSlugText('a\u0000b')).toBe(false);
    expect(isSlugText('a'.repeat(201))).toBe(false);
  });
});
