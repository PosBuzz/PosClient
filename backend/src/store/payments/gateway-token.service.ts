import { Injectable } from '@nestjs/common';
import { PaymentGatewayId, PaymentMode } from '@prisma/client';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { GatewayError, TokenSource } from './gateway-adapter';
import { openSecret, sealSecret } from './secret-box';

/** bKash allows two grant or refresh calls an hour per app; going over blocks the app for an hour (PLAN 13.3) */
export const TOKEN_CALLS_PER_HOUR = 2;
/** ShurjoPay documents no limit; a cap keeps a loop from hammering it with token calls */
export const SHURJOPAY_TOKEN_CALLS_PER_HOUR = 20;

const callsAllowed = (gateway: PaymentGatewayId) =>
  gateway === 'BKASH' ? TOKEN_CALLS_PER_HOUR : SHURJOPAY_TOKEN_CALLS_PER_HOUR;
const HOUR_MS = 3_600_000;
/** A token this close to its end is treated as ended */
const EXPIRY_MARGIN_MS = 60_000;

export const TOKEN_LIMIT_MESSAGE =
  'bKash allows only two token requests an hour for this account. Please try again later.';
const GENERIC_TOKEN_LIMIT_MESSAGE =
  'Too many sign-in requests to the payment gateway. Please try again later.';

const aadOf = (
  consumerId: number,
  gateway: PaymentGatewayId,
  mode: PaymentMode,
) => `token:${consumerId}:${gateway}:${mode}`;

/**
 * The shop's gateway access token, cached in the database (Redis is off by default). Asking for a token takes an advisory
 * lock per shop, gateway and mode, so two requests that both find the token ended make one call between them. Every call
 * to the gateway for a token is counted, and the third in an hour is refused here without calling bKash.
 */
@Injectable()
export class GatewayTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  sourceFor(
    consumerId: number,
    gateway: PaymentGatewayId,
    mode: PaymentMode,
  ): TokenSource {
    return {
      token: (request) => this.token(consumerId, gateway, mode, request),
      invalidate: () => this.invalidate(consumerId, gateway, mode),
    };
  }

  /** Forget the cached token (credentials changed, or the gateway turned it down) but keep the call count */
  async invalidate(
    consumerId: number,
    gateway: PaymentGatewayId,
    mode: PaymentMode,
  ) {
    await this.prisma.gatewayToken.updateMany({
      where: { consumer_id: consumerId, gateway, mode },
      data: { token_enc: null, refresh_enc: null, expires_at: null },
    });
  }

  private async token(
    consumerId: number,
    gateway: PaymentGatewayId,
    mode: PaymentMode,
    request: Parameters<TokenSource['token']>[0],
  ): Promise<string> {
    const key = this.config.paymentEncryptionKey;
    const aad = aadOf(consumerId, gateway, mode);
    type Outcome = { token: string } | { error: GatewayError };
    const outcome = await this.prisma.$transaction(
      async (tx): Promise<Outcome> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gwtoken:${consumerId}:${gateway}:${mode}`}))`;
        const row = await tx.gatewayToken.findUnique({
          where: {
            consumer_id_gateway_mode: {
              consumer_id: consumerId,
              gateway,
              mode,
            },
          },
        });
        const now = Date.now();
        if (
          row?.token_enc &&
          row.expires_at &&
          row.expires_at.getTime() - EXPIRY_MARGIN_MS > now
        ) {
          try {
            return { token: openSecret(row.token_enc, key, aad) };
          } catch {
            // Unreadable (key changed): fall through and ask for a new one
          }
        }
        const windowStart =
          row?.window_start && now - row.window_start.getTime() < HOUR_MS
            ? row.window_start
            : new Date(now);
        const calls =
          windowStart === row?.window_start ? (row?.calls_in_hour ?? 0) : 0;
        if (calls >= callsAllowed(gateway)) {
          return {
            error: new GatewayError(
              gateway === 'BKASH'
                ? TOKEN_LIMIT_MESSAGE
                : GENERIC_TOKEN_LIMIT_MESSAGE,
              true,
            ),
          };
        }
        // Count the call before making it: a call that fails or times out may still have used one of the two
        await tx.gatewayToken.upsert({
          where: {
            consumer_id_gateway_mode: {
              consumer_id: consumerId,
              gateway,
              mode,
            },
          },
          create: {
            consumer_id: consumerId,
            gateway,
            mode,
            window_start: windowStart,
            calls_in_hour: calls + 1,
          },
          update: { window_start: windowStart, calls_in_hour: calls + 1 },
        });
        let refresh: string | null = null;
        if (row?.refresh_enc) {
          try {
            refresh = openSecret(row.refresh_enc, key, aad);
          } catch {
            refresh = null;
          }
        }
        try {
          const granted = await request(refresh ? 'refresh' : 'grant', refresh);
          await tx.gatewayToken.update({
            where: {
              consumer_id_gateway_mode: {
                consumer_id: consumerId,
                gateway,
                mode,
              },
            },
            data: {
              token_enc: sealSecret(granted.token, key, aad),
              refresh_enc: granted.refresh
                ? sealSecret(granted.refresh, key, aad)
                : null,
              expires_at: new Date(now + granted.expiresInSeconds * 1000),
              refreshed_at: new Date(now),
            },
          });
          return { token: granted.token };
        } catch (error) {
          // The count stays; a refresh the gateway turned down is not tried again as a refresh
          await tx.gatewayToken.update({
            where: {
              consumer_id_gateway_mode: {
                consumer_id: consumerId,
                gateway,
                mode,
              },
            },
            data: { refresh_enc: null },
          });
          if (error instanceof GatewayError) return { error };
          return {
            error: new GatewayError(
              'The payment gateway did not answer. Please try again in a moment.',
              true,
            ),
          };
        }
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    if ('error' in outcome) throw outcome.error;
    return outcome.token;
  }
}
