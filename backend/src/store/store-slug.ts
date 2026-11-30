/**
 * Web addresses of products, categories and tags (docs/online-store/storefront-api.md). A slug is lower case, has no
 * spaces or slashes (the database CHECK says the same) and may hold any letters, so a Bangla name stays readable.
 */
export const SLUG_MAX_LENGTH = 80;

/** `Classic Tee (Black)` becomes `classic-tee-black`; a name with no letters or digits becomes `item` */
export function slugify(name: string): string {
  const parts = name
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu);
  const slug = (parts ?? []).join('-').slice(0, SLUG_MAX_LENGTH);
  return slug.replace(/-+$/, '') || 'item';
}

/** Checks a slug a person typed and returns it cleaned, or null when nothing usable is left */
export function cleanSlug(input: string): string | null {
  const slug = slugify(input);
  return /[\p{L}\p{N}]/u.test(input) ? slug : null;
}

/** The first of `base`, `base-2`, `base-3` ... that is not taken */
export function firstFreeSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base.slice(0, SLUG_MAX_LENGTH - 6)}-${n}`)) n += 1;
  return `${base.slice(0, SLUG_MAX_LENGTH - 6)}-${n}`;
}
