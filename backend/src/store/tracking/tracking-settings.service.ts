import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, StoreTrackingSetting } from '@prisma/client';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { maskSecret } from '../payments/redact';
import { writeStoreAudit } from '../store-provisioning';
import { sealCapiToken } from './tracking-secret';
import { UpdateTrackingDto } from './tracking.dto';

export interface TrackingActor {
  userId: number | null;
  ip: string | null;
}

export const TRACKING_KEY_MISSING =
  'This server cannot save access tokens yet. Please contact PosBuzz support.';
const RECENT_EVENTS = 10;

/** What the storefront may know: the public ids of the tags that are switched on, never a token */
export interface PublicTracking {
  meta_pixel_id: string | null;
  ga4_measurement_id: string | null;
}

export function publicTracking(
  row: Pick<
    StoreTrackingSetting,
    'meta_enabled' | 'meta_pixel_id' | 'ga4_enabled' | 'ga4_measurement_id'
  > | null,
): PublicTracking | null {
  const meta = row?.meta_enabled ? row.meta_pixel_id : null;
  const ga4 = row?.ga4_enabled ? row.ga4_measurement_id : null;
  return meta || ga4 ? { meta_pixel_id: meta, ga4_measurement_id: ga4 } : null;
}

/** The Connect Pixel / Google Analytics settings of a shop (PLAN 27.6). The token goes in and never comes out. */
@Injectable()
export class TrackingSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async get(consumerId: number) {
    const [row, events] = await Promise.all([
      this.prisma.storeTrackingSetting.findUnique({
        where: { consumer_id: consumerId },
      }),
      this.prisma.conversionEvent.findMany({
        where: { consumer_id: consumerId },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: RECENT_EVENTS,
        select: {
          id: true,
          status: true,
          value: true,
          last_error: true,
          created_at: true,
          sent_at: true,
          sale: { select: { sale_number: true } },
        },
      }),
    ]);
    return {
      meta_enabled: row?.meta_enabled ?? false,
      meta_pixel_id: row?.meta_pixel_id ?? null,
      capi_token_set: Boolean(row?.capi_token_enc),
      capi_token_hint: row?.capi_token_hint ?? null,
      meta_test_event_code: row?.meta_test_event_code ?? null,
      ga4_enabled: row?.ga4_enabled ?? false,
      ga4_measurement_id: row?.ga4_measurement_id ?? null,
      /** False when the server has no encryption key: a token cannot be saved */
      encryption_ready: this.config.paymentEncryptionKey !== '',
      recent_events: events.map((event) => ({
        id: event.id,
        order_number: event.sale.sale_number,
        status: event.status,
        value: Number(event.value).toFixed(2),
        reason: event.last_error,
        created_at: event.created_at,
        sent_at: event.sent_at,
      })),
    };
  }

  async update(
    consumerId: number,
    dto: UpdateTrackingDto,
    actor: TrackingActor,
  ) {
    const key = this.config.paymentEncryptionKey;
    if (dto.capi_token && !key) {
      throw new ServiceUnavailableException(TRACKING_KEY_MISSING);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tracking:${consumerId}`}))`;
      const current = await tx.storeTrackingSetting.findUnique({
        where: { consumer_id: consumerId },
      });
      const pick = <T>(sent: T | undefined, saved: T) =>
        sent === undefined ? saved : sent;
      const next = {
        meta_enabled: pick(dto.meta_enabled, current?.meta_enabled ?? false),
        meta_pixel_id: pick(dto.meta_pixel_id, current?.meta_pixel_id ?? null),
        meta_test_event_code: pick(
          dto.meta_test_event_code,
          current?.meta_test_event_code ?? null,
        ),
        ga4_enabled: pick(dto.ga4_enabled, current?.ga4_enabled ?? false),
        ga4_measurement_id: pick(
          dto.ga4_measurement_id,
          current?.ga4_measurement_id ?? null,
        ),
      };
      if (next.meta_enabled && !next.meta_pixel_id) {
        throw new BadRequestException(
          'Enter your Pixel ID before turning Meta on.',
        );
      }
      if (next.ga4_enabled && !next.ga4_measurement_id) {
        throw new BadRequestException(
          'Enter your Measurement ID before turning Google Analytics on.',
        );
      }
      // A token belongs to its Pixel: changing the Pixel without a new token drops the old one
      const pixelChanged =
        current !== null && next.meta_pixel_id !== current.meta_pixel_id;
      const secret: Prisma.StoreTrackingSettingUncheckedUpdateInput =
        dto.capi_token
          ? {
              capi_token_enc: sealCapiToken(dto.capi_token, key, consumerId),
              capi_token_hint: maskSecret(dto.capi_token),
            }
          : dto.remove_capi_token || pixelChanged
            ? { capi_token_enc: null, capi_token_hint: null }
            : {};
      await tx.storeTrackingSetting.upsert({
        where: { consumer_id: consumerId },
        create: {
          consumer_id: consumerId,
          ...next,
          ...(secret as { capi_token_enc?: string; capi_token_hint?: string }),
        },
        update: { ...next, ...secret },
      });
      // Field names and public ids only: never the token or anything derived from it
      const changed = Object.keys(next).filter(
        (field) =>
          next[field as keyof typeof next] !==
          (current?.[field as keyof typeof next] ??
            (field.endsWith('enabled') ? false : null)),
      );
      if ('capi_token_enc' in secret) {
        changed.push(dto.capi_token ? 'capi_token' : 'capi_token_removed');
      }
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'tracking.updated',
        entity: 'tracking',
        diff: { changed },
      });
    });
    return this.get(consumerId);
  }
}
