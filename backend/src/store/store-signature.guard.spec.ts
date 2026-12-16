import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { signStoreHost } from './store-host';
import { SignedStoreHost, StoreSignatureGuard } from './store-signature.guard';

const SECRET = 'a-test-secret-that-is-long-enough-0123456789';

type Headers = Record<string, string | undefined>;

function context(headers: Headers) {
  const request: Record<string | symbol, unknown> = {
    get: (name: string) => headers[name.toLowerCase()],
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

const guardWith = (secret: string) =>
  new StoreSignatureGuard({ storeInternalSecret: secret } as ConfigService);

const nowSeconds = () => Math.floor(Date.now() / 1000);
const signedHeaders = (host: string, secret = SECRET, at = nowSeconds()) => ({
  'x-store-host': host,
  'x-store-timestamp': String(at),
  'x-store-signature': signStoreHost(host, at, secret),
});

describe('StoreSignatureGuard', () => {
  it('[BE-STORE-020] a request signed with the shared secret passes and carries the host', () => {
    const { ctx, request } = context(signedHeaders('rupkotha.localhost'));
    expect(guardWith(SECRET).canActivate(ctx)).toBe(true);
    const symbols = Object.getOwnPropertySymbols(request);
    expect(request[symbols[0]]).toBe('rupkotha.localhost');
  });

  it('[BE-STORE-021] a request signed with another secret is refused with one generic message', () => {
    const { ctx } = context(
      signedHeaders('rupkotha.localhost', 'x'.repeat(40)),
    );
    expect(() => guardWith(SECRET).canActivate(ctx)).toThrow(
      new ForbiddenException('Invalid store signature.'),
    );
  });

  it('[BE-STORE-022] a request with no headers, or a stale timestamp, is refused', () => {
    expect(() => guardWith(SECRET).canActivate(context({}).ctx)).toThrow(
      ForbiddenException,
    );
    const stale = signedHeaders(
      'rupkotha.localhost',
      SECRET,
      nowSeconds() - 3600,
    );
    expect(() => guardWith(SECRET).canActivate(context(stale).ctx)).toThrow(
      'Invalid store signature.',
    );
  });

  it('[BE-STORE-023] with no secret configured every request is refused, even one signed with an empty secret', () => {
    const { ctx } = context(signedHeaders('rupkotha.localhost', ''));
    expect(() => guardWith('').canActivate(ctx)).toThrow(
      'Invalid store signature.',
    );
  });

  it('[BE-STORE-024] the host decorator reads what the guard stored', () => {
    const { ctx, request } = context(signedHeaders('rupkotha.localhost'));
    guardWith(SECRET).canActivate(ctx);
    class Probe {
      handler(@SignedStoreHost() _host: string) {}
    }
    const metadata = Reflect.getMetadata(
      '__routeArguments__',
      Probe,
      'handler',
    ) as Record<
      string,
      { factory: (d: unknown, c: ExecutionContext) => string }
    >;
    const factory = Object.values(metadata)[0].factory;
    expect(factory(undefined, ctx)).toBe('rupkotha.localhost');
    expect(request).toBeDefined();
  });
});
