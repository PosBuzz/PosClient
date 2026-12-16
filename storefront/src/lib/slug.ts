/** Slugs can be Bangla, so they are percent-encoded exactly once in every URL we build. */
export function decodeSlug(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export const encodeSlug = (slug: string) => encodeURIComponent(slug);

export const productPath = (slug: string) => `/products/${encodeSlug(slug)}`;
export const categoryPath = (slug: string) => `/categories/${encodeSlug(slug)}`;
export const tagPath = (slug: string) => `/tags/${encodeSlug(slug)}`;

/** A slug the API could know: `.`/`..` would change the request path, and the API refuses control characters */
export const isUsableSlug = (slug: string) =>
  // eslint-disable-next-line no-control-regex
  slug.length > 0 && slug.length <= 200 && slug !== '.' && slug !== '..' && !/[\u0000-\u001f\u007f]/.test(slug);
