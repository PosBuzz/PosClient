import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { StorefrontRevalidateService } from './storefront-revalidate.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Clears the storefront's cache for the signed-in shop after any change that succeeded */
@Injectable()
export class StorefrontRevalidateInterceptor implements NestInterceptor {
  constructor(private readonly revalidate: StorefrontRevalidateService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method)) return next.handle();
    return next.handle().pipe(
      tap(() => {
        // Fire and forget: the shop's answer never waits for the storefront
        void this.revalidate.trigger(Number(request.user.consumer_id));
      }),
    );
  }
}
