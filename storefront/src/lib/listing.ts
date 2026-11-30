/** The listing pages' query string, read defensively */
export type Search = Record<string, string | string[] | undefined>;

export const SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
] as const;
export type Sort = (typeof SORTS)[number]['value'];

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

export interface ListingParams {
  /** What the visitor typed, trimmed and capped */
  q: string;
  /** Searched only from 2 characters (the API's rule) */
  search: string | undefined;
  sort: Sort;
  cursor: string | undefined;
}

export function listingParams(search: Search): ListingParams {
  // eslint-disable-next-line no-control-regex
  const q = Array.from(first(search.q).replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, 80).join('').trim();
  const sort = SORTS.find((option) => option.value === first(search.sort))?.value ?? 'newest';
  const cursor = first(search.cursor);
  return { q, search: q.length >= 2 ? q : undefined, sort, cursor: cursor && cursor.length <= 300 ? cursor : undefined };
}

export function listingHref(path: string, params: { q?: string; sort?: Sort; cursor?: string }): string {
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.sort && params.sort !== 'newest') query.set('sort', params.sort);
  if (params.cursor) query.set('cursor', params.cursor);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}
