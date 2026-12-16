import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';
import { ConfigService } from '../config/config.service';
import { verifyStoreSignature } from './store-host';

export const STORE_HOST_HEADER = 'x-store-host';
export const STORE_TIMESTAMP_HEADER = 'x-store-timestamp';
export const STORE_SIGNATURE_HEADER = 'x-store-signature';

const SIGNED_HOST = Symbol('signedStoreHost');
type SignedRequest = Request & { [SIGNED_HOST]?: string };

/**
 * Every storefront to API call carries `X-Store-Host`, `X-Store-Timestamp` and `X-Store-Signature` (HMAC-SHA256 of
 * `<timestamp>.<host>` with the secret shared through `STORE_INTERNAL_SECRET`; PLAN 4.4). The public API trusts a host
 * only when the signature is valid and fresh. A missing secret, a missing header and a bad signature all answer the same
 * 403, so a caller learns nothing about which part was wrong.
 */
@Injectable()
export class StoreSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SignedRequest>();
    const secret = this.config.storeInternalSecret;
    const checked = secret
      ? verifyStoreSignature(
          {
            host: request.get(STORE_HOST_HEADER),
            timestamp: request.get(STORE_TIMESTAMP_HEADER),
            signature: request.get(STORE_SIGNATURE_HEADER),
          },
          secret,
          Math.floor(Date.now() / 1000),
        )
      : { valid: false as const };
    if (!checked.valid) {
      throw new ForbiddenException('Invalid store signature.');
    }
    request[SIGNED_HOST] = checked.host;
    return true;
  }
}

/** The host the storefront signed, once `StoreSignatureGuard` accepted the request */
export const signedHostOf = (request: Request): string =>
  (request as SignedRequest)[SIGNED_HOST] as string;

/** The host the storefront signed (only on a route behind `StoreSignatureGuard`) */
export const SignedStoreHost = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string =>
    signedHostOf(context.switchToHttp().getRequest<Request>()),
);
