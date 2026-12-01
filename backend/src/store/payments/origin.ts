import { Request } from 'express';

/** `X-Store-Origin` is the address the customer is on. Its host must be the signed host, so it can only choose scheme and port. */
export function originOf(request: Request, host: string): string {
  const raw = request.get('x-store-origin') ?? '';
  try {
    const url = new URL(raw);
    if (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.hostname === host &&
      !url.username
    ) {
      return url.origin;
    }
  } catch {
    // fall through
  }
  return `https://${host}`;
}
