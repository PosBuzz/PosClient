import {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { STORE_HOST_HEADER } from './store-signature.guard';

/** The caching hints of storefront-api.md section 2 */
export const CATALOG_CACHE = 'public, max-age=30, stale-while-revalidate=120';
export const SITE_CACHE = 'public, max-age=15';
export const NO_STORE = 'no-store';

/**
 * Sets `Cache-Control` on a public store answer. Every shop uses the same URLs and only the signed host header tells them
 * apart, so every answer also says `Vary: X-Store-Host`: a cache in between must never hand one shop another's data.
 * Errors are never cacheable.
 */
class StoreCacheInterceptor implements NestInterceptor {
  constructor(private readonly value: string) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const response = context.switchToHttp().getResponse<Response>();
    // A preview answer carries unpublished content: never cacheable
    const preview = !!context.switchToHttp().getRequest<Request>().query
      ?.preview;
    response.vary(STORE_HOST_HEADER);
    response.setHeader('Cache-Control', NO_STORE);
    return next.handle().pipe(
      tap(() => {
        if (!preview) response.setHeader('Cache-Control', this.value);
      }),
    );
  }
}

export const StoreCache = (value: string) =>
  UseInterceptors(new StoreCacheInterceptor(value));
