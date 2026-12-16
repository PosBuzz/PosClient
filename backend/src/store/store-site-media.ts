/** Most pictures one site version can name */
export const SITE_MEDIA_MAX = 200;
const INT_MAX = 2147483647;

/**
 * Every media id named in a storefront version (storefront-api.md section 6): keys called `media_id` or `..._media_id`
 * (and the `..._ids` list form), at any depth. The caller still has to check each one belongs to the shop.
 */
export function siteMediaIds(data: unknown): number[] {
  const found = new Set<number>();
  const add = (value: unknown) => {
    if (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value > 0 &&
      value <= INT_MAX &&
      found.size < SITE_MEDIA_MAX
    ) {
      found.add(value);
    }
  };
  const walk = (node: unknown) => {
    if (typeof node !== 'object' || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (/(^|_)media_id$/.test(key)) add(value);
      else if (/(^|_)media_ids$/.test(key) && Array.isArray(value)) {
        value.forEach(add);
      } else walk(value);
    }
  };
  walk(data);
  return [...found];
}
