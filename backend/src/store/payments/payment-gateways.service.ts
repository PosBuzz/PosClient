import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentMode, Prisma, StorePaymentGateway } from '@prisma/client';
import { ConfigService } from '../../config/config.service';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ADAPTERS, adapterBySlug } from './adapters';
import {
  Credentials,
  GatewayContext,
  GatewayError,
  PaymentGatewayAdapter,
} from './gateway-adapter';
import { FetchGatewayHttp } from './gateway-http';
import { GatewayTokenService } from './gateway-token.service';
import { maskSecret } from './redact';
import { openSecret, SecretBoxError, sealSecret } from './secret-box';

/** Who did it: a shop user, or PosBuzz support inside a support session (shown to the owner, PLAN 13.4) */
export interface PaymentActor {
  userId?: number | null;
  ip?: string | null;
  support?: { adminId: number; name: string };
}

export const SUPPORT_SESSION_MAX_HOURS = 24;
export const ENCRYPTION_MISSING =
  'Payment credentials cannot be saved on this server yet. Please contact PosBuzz support.';

type SealedSets = Partial<Record<PaymentMode, Credentials>>;
type HintSets = Partial<Record<PaymentMode, Record<string, string>>>;

// eslint-disable-next-line no-control-regex
const FIELD_VALUE = /^[^\u0000-\u001f\u007f]{1,400}$/;

const credentialsAad = (consumerId: number, gateway: string) =>
  `cred:${consumerId}:${gateway}`;

export const newWebhookToken = () => randomBytes(24).toString('base64url');

@Injectable()
export class PaymentGatewaysService {
  private readonly http = new FetchGatewayHttp();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly features: FeatureService,
    private readonly tokens: GatewayTokenService,
  ) {}

  private adapterOr404(slug: string): PaymentGatewayAdapter {
    const adapter = adapterBySlug(slug);
    if (!adapter) {
      throw new NotFoundException('That payment gateway does not exist.');
    }
    return adapter;
  }

  private requireKey(): string {
    const key = this.config.paymentEncryptionKey;
    if (!key) {
      throw new HttpException(
        ENCRYPTION_MISSING,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return key;
  }

  /** The shop's row for a gateway; created (Off, Sandbox) on first use, with its own IPN token */
  async ensureRow(
    consumerId: number,
    adapter: PaymentGatewayAdapter,
  ): Promise<StorePaymentGateway> {
    const existing = await this.prisma.storePaymentGateway.findUnique({
      where: {
        consumer_id_gateway: {
          consumer_id: consumerId,
          gateway: adapter.prismaId,
        },
      },
    });
    if (existing) return existing;
    try {
      return await this.prisma.storePaymentGateway.create({
        data: {
          consumer_id: consumerId,
          gateway: adapter.prismaId,
          webhook_token: newWebhookToken(),
          position: Object.keys(ADAPTERS).indexOf(adapter.prismaId),
        },
      });
    } catch (error) {
      // Two first visits at once: the other one made the row
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return this.prisma.storePaymentGateway.findUniqueOrThrow({
          where: {
            consumer_id_gateway: {
              consumer_id: consumerId,
              gateway: adapter.prismaId,
            },
          },
        });
      }
      throw error;
    }
  }

  ipnUrl(adapter: PaymentGatewayAdapter, token: string): string {
    return `${this.config.publicApiUrl}/api/v1/public/pay/${adapter.id}/${token}/ipn`;
  }

  /** Everything the Payments screen shows. Credentials never appear: only the hints saved with them. */
  async overview(consumerId: number) {
    const [gateways, manual, supportSession, canUse, limit, activity] =
      await Promise.all([
        Promise.all(
          Object.values(ADAPTERS).map((a) => this.ensureRow(consumerId, a)),
        ),
        this.prisma.storePaymentMethod.findMany({
          where: {
            consumer_id: consumerId,
            method: { in: ['MANUAL_BKASH', 'MANUAL_NAGAD'] },
          },
          orderBy: { position: 'asc' },
        }),
        this.activeSupportSession(consumerId),
        this.features.has(consumerId, FEATURE_KEYS.onlineStorePaymentGateways),
        this.features.limit(
          consumerId,
          FEATURE_KEYS.onlineStorePaymentGateways,
        ),
        this.prisma.storeAuditLog.findMany({
          where: { consumer_id: consumerId, entity: 'payment' },
          orderBy: { id: 'desc' },
          take: 20,
          select: {
            action: true,
            entity_id: true,
            created_at: true,
            support_name: true,
            user: { select: { name: true } },
          },
        }),
      ]);
    const onCount = gateways.filter((g) => g.enabled).length;
    return {
      encryption_ready: this.config.paymentEncryptionKey !== '',
      plan: { gateways_allowed: canUse, limit, on: onCount },
      gateways: gateways.map((row) => {
        const adapter = ADAPTERS[row.gateway];
        const hints = (row.credentials_hint ?? {}) as HintSets;
        return {
          gateway: adapter.id,
          label: adapter.label,
          mode: row.mode,
          enabled: row.enabled,
          status: row.status,
          display_name: row.display_name,
          instructions: row.instructions,
          fields: adapter.requiredFields.map((f) => ({
            ...f,
            // What may be shown again: a plain identifier in full, a secret as ••••1234, nothing for a key
            hint: hints[row.mode]?.[f.name] ?? null,
          })),
          credentials_saved: {
            SANDBOX: hints.SANDBOX !== undefined,
            LIVE: hints.LIVE !== undefined,
          },
          last_test_at: row.last_test_at,
          last_test_ok: row.last_test_ok,
          last_test_mode: row.last_test_mode,
          webhook: {
            setup: adapter.webhookSetup,
            url:
              adapter.webhookSetup === 'none' ||
              adapter.webhookSetup === 'per-request'
                ? null
                : this.ipnUrl(adapter, row.webhook_token),
          },
        };
      }),
      manual: ['MANUAL_BKASH', 'MANUAL_NAGAD'].map((method) => {
        const row = manual.find((m) => m.method === method);
        return {
          method,
          enabled: row?.enabled ?? false,
          account_number: row?.account_number ?? null,
          instructions: row?.instructions ?? null,
        };
      }),
      support_session: supportSession && {
        expires_at: supportSession.expires_at,
      },
      // The owner sees what was done and by whom, including PosBuzz support (PLAN 13.4)
      activity: activity.map((a) => ({
        action: a.action,
        target: a.entity_id,
        at: a.created_at,
        by: a.support_name
          ? `PosBuzz support (${a.support_name})`
          : (a.user?.name ?? 'The system'),
      })),
    };
  }

  /** Saves the credentials of one mode. Missing or empty fields keep their saved value, so a secret is never sent back to be kept. */
  async saveCredentials(
    consumerId: number,
    slug: string,
    input: { mode?: PaymentMode; fields: Record<string, string> },
    actor: PaymentActor,
  ) {
    const adapter = this.adapterOr404(slug);
    const key = this.requireKey();
    const row = await this.ensureRow(consumerId, adapter);
    const mode = input.mode ?? row.mode;
    const known = new Map(adapter.requiredFields.map((f) => [f.name, f]));
    const incoming: Credentials = {};
    for (const [name, value] of Object.entries(input.fields ?? {})) {
      if (!known.has(name)) {
        throw new BadRequestException(
          `"${name}" is not a field of ${adapter.label}.`,
        );
      }
      if (typeof value !== 'string' || value.trim() === '') continue;
      if (!FIELD_VALUE.test(value.trim())) {
        throw new BadRequestException(
          `${known.get(name)!.label} is not valid.`,
        );
      }
      incoming[name] = value.trim();
    }
    const sets = this.openSets(row, key);
    const merged = { ...(sets[mode] ?? {}), ...incoming };
    const missing = adapter.requiredFields.filter((f) => !merged[f.name]);
    if (missing.length) {
      throw new BadRequestException(
        `Enter ${missing.map((f) => f.label).join(', ')}.`,
      );
    }
    sets[mode] = merged;
    const hints = ((row.credentials_hint ?? {}) as HintSets) ?? {};
    hints[mode] = Object.fromEntries(
      adapter.requiredFields.map((f) => [
        f.name,
        f.kind === 'text'
          ? merged[f.name]
          : f.kind === 'secret'
            ? maskSecret(merged[f.name])
            : 'saved',
      ]),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.storePaymentGateway.update({
        where: { id: row.id },
        data: {
          credentials_enc: sealSecret(
            JSON.stringify(sets),
            key,
            credentialsAad(consumerId, adapter.prismaId),
          ),
          credentials_hint: hints,
          // New keys have not been tested and must not take payments until they are
          enabled: false,
          status: 'NOT_SET_UP',
          last_test_ok: null,
          last_test_at: null,
          last_test_mode: null,
        },
      });
      // The old token goes, the count of token calls stays: bKash allows two an hour per app however often keys are saved
      await tx.gatewayToken.updateMany({
        where: { consumer_id: consumerId, gateway: adapter.prismaId, mode },
        data: { token_enc: null, refresh_enc: null, expires_at: null },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.credentials_saved',
        adapter.id,
        {
          mode,
          // Names only, never values
          fields: Object.keys(incoming),
        },
      );
    });
    return this.overview(consumerId);
  }

  async update(
    consumerId: number,
    slug: string,
    input: {
      mode?: PaymentMode;
      enabled?: boolean;
      display_name?: string | null;
      instructions?: string | null;
    },
    actor: PaymentActor,
  ) {
    const adapter = this.adapterOr404(slug);
    const row = await this.ensureRow(consumerId, adapter);
    const data: Prisma.StorePaymentGatewayUpdateInput = {};
    const diff: Record<string, unknown> = {};
    if (input.display_name !== undefined) {
      data.display_name = input.display_name?.trim() || null;
      diff.display_name = data.display_name;
    }
    if (input.instructions !== undefined) {
      data.instructions = input.instructions?.trim() || null;
      diff.instructions = data.instructions;
    }
    if (input.mode !== undefined && input.mode !== row.mode) {
      // Another mode is another set of keys and another test; the gateway goes Off until it passes again
      data.mode = input.mode;
      data.enabled = false;
      data.status = 'NOT_SET_UP';
      data.last_test_ok = null;
      data.last_test_at = null;
      data.last_test_mode = null;
      diff.mode = input.mode;
      diff.enabled = false;
    }
    if (
      input.enabled !== undefined &&
      !(input.mode !== undefined && input.mode !== row.mode)
    ) {
      if (input.enabled) {
        await this.assertCanTurnOn(consumerId, row);
        data.enabled = true;
        data.status = 'ON';
      } else {
        data.enabled = false;
        data.status = row.last_test_ok ? 'TESTING' : 'NOT_SET_UP';
      }
      diff.enabled = data.enabled;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.storePaymentGateway.update({ where: { id: row.id }, data });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.gateway_updated',
        adapter.id,
        diff as Prisma.InputJsonValue,
      );
    });
    return this.overview(consumerId);
  }

  private async assertCanTurnOn(consumerId: number, row: StorePaymentGateway) {
    if (
      !(await this.features.has(
        consumerId,
        FEATURE_KEYS.onlineStorePaymentGateways,
      ))
    ) {
      throw new ForbiddenException(
        "Your plan doesn't include online payment gateways.",
      );
    }
    const limit = await this.features.limit(
      consumerId,
      FEATURE_KEYS.onlineStorePaymentGateways,
    );
    if (limit !== null && !row.enabled) {
      const on = await this.prisma.storePaymentGateway.count({
        where: { consumer_id: consumerId, enabled: true },
      });
      if (on >= limit) {
        throw new ForbiddenException(
          `Your plan allows ${limit} online payment gateway${limit === 1 ? '' : 's'}. Turn another one off first.`,
        );
      }
    }
    if (!row.credentials_enc) {
      throw new BadRequestException(
        'Save the credentials and test them first.',
      );
    }
    if (!row.last_test_ok || row.last_test_mode !== row.mode) {
      throw new BadRequestException(
        `Test the connection in ${row.mode === 'LIVE' ? 'Live' : 'Sandbox'} mode before turning it on.`,
      );
    }
  }

  /** Runs the gateway's own credential check, in the mode now selected, and keeps the plain result */
  async test(consumerId: number, slug: string, actor: PaymentActor) {
    const adapter = this.adapterOr404(slug);
    const row = await this.ensureRow(consumerId, adapter);
    let outcome: { ok: boolean; message: string };
    try {
      const { ctx } = await this.contextFor(consumerId, adapter, row);
      outcome = await adapter.testCredentials(ctx);
    } catch (error) {
      outcome = {
        ok: false,
        message:
          error instanceof GatewayError
            ? error.message
            : error instanceof BadRequestException ||
                error instanceof HttpException
              ? error.message
              : 'The connection test could not run.',
      };
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.storePaymentGateway.update({
        where: { id: row.id },
        data: {
          last_test_at: new Date(),
          last_test_ok: outcome.ok,
          last_test_mode: row.mode,
          // A gateway that is On and fails its test needs attention, but keeps its On switch for the shop to decide
          status: outcome.ok
            ? row.enabled
              ? 'ON'
              : 'TESTING'
            : row.enabled
              ? 'NEEDS_ATTENTION'
              : 'NOT_SET_UP',
        },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.gateway_tested',
        adapter.id,
        { mode: row.mode, ok: outcome.ok },
      );
    });
    return outcome;
  }

  async rotateWebhookToken(
    consumerId: number,
    slug: string,
    actor: PaymentActor,
  ) {
    const adapter = this.adapterOr404(slug);
    const row = await this.ensureRow(consumerId, adapter);
    await this.prisma.$transaction(async (tx) => {
      await tx.storePaymentGateway.update({
        where: { id: row.id },
        data: { webhook_token: newWebhookToken() },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.webhook_rotated',
        adapter.id,
        {},
      );
    });
    return this.overview(consumerId);
  }

  async updateManual(
    consumerId: number,
    method: 'MANUAL_BKASH' | 'MANUAL_NAGAD',
    input: {
      enabled?: boolean;
      account_number?: string | null;
      instructions?: string | null;
    },
    actor: PaymentActor,
  ) {
    const existing = await this.prisma.storePaymentMethod.findUnique({
      where: { consumer_id_method: { consumer_id: consumerId, method } },
    });
    const account =
      input.account_number === undefined
        ? (existing?.account_number ?? null)
        : input.account_number?.trim() || null;
    const enabled = input.enabled ?? existing?.enabled ?? false;
    if (enabled && !account) {
      throw new BadRequestException(
        'Enter the number customers should send the money to.',
      );
    }
    const instructions =
      input.instructions === undefined
        ? (existing?.instructions ?? null)
        : input.instructions?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      await tx.storePaymentMethod.upsert({
        where: { consumer_id_method: { consumer_id: consumerId, method } },
        create: {
          consumer_id: consumerId,
          method,
          enabled,
          account_number: account,
          instructions,
          position: method === 'MANUAL_BKASH' ? 10 : 11,
        },
        update: { enabled, account_number: account, instructions },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.manual_updated',
        method,
        { enabled },
      );
    });
    return this.overview(consumerId);
  }

  // ----- Support session (PLAN 13.4)

  async grantSupportAccess(
    consumerId: number,
    hours: number,
    actor: PaymentActor,
  ) {
    const length = Math.min(
      Math.max(Math.floor(hours) || 0, 1),
      SUPPORT_SESSION_MAX_HOURS,
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.storeSupportSession.updateMany({
        where: {
          consumer_id: consumerId,
          revoked_at: null,
          expires_at: { gt: new Date() },
        },
        data: { revoked_at: new Date() },
      });
      await tx.storeSupportSession.create({
        data: {
          consumer_id: consumerId,
          granted_by_id: actor.userId ?? null,
          expires_at: new Date(Date.now() + length * 3_600_000),
        },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.support_allowed',
        'support',
        { hours: length },
      );
    });
    return this.overview(consumerId);
  }

  async revokeSupportAccess(consumerId: number, actor: PaymentActor) {
    await this.prisma.$transaction(async (tx) => {
      await tx.storeSupportSession.updateMany({
        where: {
          consumer_id: consumerId,
          revoked_at: null,
          expires_at: { gt: new Date() },
        },
        data: { revoked_at: new Date() },
      });
      await this.audit(
        tx,
        consumerId,
        actor,
        'payment.support_revoked',
        'support',
        {},
      );
    });
    return this.overview(consumerId);
  }

  activeSupportSession(consumerId: number) {
    return this.prisma.storeSupportSession.findFirst({
      where: {
        consumer_id: consumerId,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
      orderBy: { expires_at: 'desc' },
    });
  }

  /** Support may act on a shop only while its owner's session is open */
  async assertSupportSession(consumerId: number) {
    if (!(await this.activeSupportSession(consumerId))) {
      throw new ForbiddenException(
        'The shop has not allowed PosBuzz support to set up its payments (or the time ran out).',
      );
    }
  }

  // ----- Used by the payment pipeline

  /** Decrypts the shop's credentials for the mode the gateway is in and builds what an adapter needs; never logged */
  async contextFor(
    consumerId: number,
    adapter: PaymentGatewayAdapter,
    row?: StorePaymentGateway,
    modeOverride?: PaymentMode,
  ): Promise<{ ctx: GatewayContext; row: StorePaymentGateway }> {
    const gateway = row ?? (await this.ensureRow(consumerId, adapter));
    const key = this.requireKey();
    const mode = modeOverride ?? gateway.mode;
    const credentials = this.openSets(gateway, key)[mode];
    if (!credentials) {
      throw new BadRequestException(
        `Save the ${mode === 'LIVE' ? 'Live' : 'Sandbox'} credentials first.`,
      );
    }
    return {
      row: gateway,
      ctx: {
        consumerId,
        gateway: adapter.prismaId,
        mode,
        credentials,
        baseUrl: this.config.gatewayBaseUrl(adapter.id, mode),
        http: this.http,
        tokens: this.tokens.sourceFor(consumerId, adapter.prismaId, mode),
      },
    };
  }

  private openSets(row: StorePaymentGateway, key: string): SealedSets {
    if (!row.credentials_enc) return {};
    try {
      return JSON.parse(
        openSecret(
          row.credentials_enc,
          key,
          credentialsAad(row.consumer_id, row.gateway),
        ),
      ) as SealedSets;
    } catch (error) {
      if (error instanceof SecretBoxError) {
        throw new BadRequestException(
          'The saved credentials can no longer be read. Please enter them again.',
        );
      }
      throw error;
    }
  }

  async audit(
    tx: Prisma.TransactionClient,
    consumerId: number,
    actor: PaymentActor,
    action: string,
    entityId: string,
    diff: Prisma.InputJsonValue,
  ) {
    await tx.storeAuditLog.create({
      data: {
        consumer_id: consumerId,
        user_id: actor.support ? null : (actor.userId ?? null),
        action,
        entity: 'payment',
        entity_id: entityId,
        diff,
        ip: actor.ip ?? null,
        support_name: actor.support?.name ?? null,
      },
    });
  }
}
