import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { isIP } from 'net';
import { StoreRateLimiter } from './store-rate-limiter';
import { signedHostOf } from './store-signature.guard';

export const TOO_MANY_REQUESTS =
  'Too many requests. Please wait a moment and try again.';

export interface StoreRateRule {
  /** A name for the counters; routes with the same name share them */
  name: string;
  /** Calls a minute for one shop (signed host) */
  perShop: number;
  /** Calls a minute for one visitor address, where the route is one a visitor's own action causes */
  perVisitor?: number;
}

const RULE = 'storeRateRule';
export const StoreRate = (rule: StoreRateRule) => SetMetadata(RULE, rule);

/**
 * The visitor behind a signed call. The storefront is the caller, so the connection's address is the storefront's; it puts
 * the visitor's address in `X-Forwarded-For` (storefront-api.md section 1). The first entry is read, and only a real IP
 * address is accepted. This is trusted only because the signature guard ran first.
 */
export function visitorAddress(request: Request): string {
  const forwarded = request.get('x-forwarded-for')?.split(',')[0].trim();
  return forwarded && isIP(forwarded) ? forwarded : (request.ip ?? 'unknown');
}

/** Per-visitor and per-shop limits on the public store routes. Use after `StoreSignatureGuard`. */
@Injectable()
export class StoreRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: StoreRateLimiter,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const rule = this.reflector.get<StoreRateRule | undefined>(
      RULE,
      context.getHandler(),
    );
    if (!rule) return true;
    const request = context.switchToHttp().getRequest<Request>();
    // The visitor is counted first, so one visitor over the limit does not use up the shop's allowance
    if (rule.perVisitor !== undefined) {
      this.count(
        context,
        `${rule.name}:ip:${visitorAddress(request)}`,
        rule.perVisitor,
      );
    }
    this.count(
      context,
      `${rule.name}:host:${signedHostOf(request)}`,
      rule.perShop,
    );
    return true;
  }

  private count(context: ExecutionContext, key: string, limit: number) {
    hitLimit(
      this.limiter,
      context.switchToHttp().getResponse<Response>(),
      key,
      limit,
    );
  }
}

/** Counts one call and answers 429 with `Retry-After` when over; the guard and routes with their own keys (a phone) share it */
export function hitLimit(
  limiter: StoreRateLimiter,
  response: Response,
  key: string,
  limit: number,
) {
  const result = limiter.hit(key, limit);
  if (result.allowed) return;
  response.setHeader('Retry-After', String(result.retryAfter));
  throw new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      message: TOO_MANY_REQUESTS,
      error: 'Too Many Requests',
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
