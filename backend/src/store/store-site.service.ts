import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { GroupPermission } from '../common/features/permission-catalog';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { StoreCollectionsService } from './store-collections.service';
import { toStoreImage } from './store-image';
import { writeStoreAudit } from './store-provisioning';
import { SaveSiteDto } from './store-site.dto';
import { siteMediaIds } from './store-site-media';
import { lockStore } from './store-web';
import { StoreActor, StoreService } from './store.service';
import { validateStorefrontData } from './storefront-schema';

/** Under the request body limit, with room to spare; a real site is a few KB */
export const SITE_MAX_BYTES = 90_000;
export const SITE_CHANGED =
  'Someone else changed the site. Reload the page to see their changes, then save again.';
export const SITE_NEEDS_EDIT =
  'You need the Edit storefront permission to change the site.';
export const SITE_NEEDS_SEO =
  'You need the SEO & Google permission to change search settings.';

/** JSON with sorted keys, so the same content is the same text however the database orders it */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const revision = (data: unknown) =>
  createHash('sha256').update(stableJson(data)).digest('hex').slice(0, 32);

/** Leading and trailing blanks are typing accidents, not content */
function trimmed(value: unknown): unknown {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(trimmed);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, trimmed(entry)]),
    );
  }
  return value;
}

/** The content with defaults filled in, or as stored when an older version no longer passes */
const normalised = (data: unknown): Record<string, unknown> => {
  const checked = validateStorefrontData(data);
  return (checked.ok ? checked.data : data) as Record<string, unknown>;
};

/**
 * The theme tabs (home page, header, menu, look, about, footer, chat, SEO): one draft per shop that goes live with
 * Publish (`StoreService.publish`), and the earlier published versions that can be brought back into the draft.
 */
@Injectable()
export class StoreSiteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly collections: StoreCollectionsService,
    private readonly config: ConfigService,
  ) {}

  async get(consumerId: number) {
    const store = await this.store.ensureStore(consumerId);
    const [draft, published, domain, collections] = await Promise.all([
      this.prisma.storefrontVersion.findFirstOrThrow({
        where: { consumer_id: consumerId, status: 'DRAFT' },
      }),
      this.prisma.storefrontVersion.findFirst({
        where: { consumer_id: consumerId, status: 'PUBLISHED' },
      }),
      this.prisma.storeDomain.findFirst({
        where: { consumer_id: consumerId, is_primary: true },
        select: { hostname: true },
      }),
      this.collections.list(consumerId),
    ]);
    const data = normalised(draft.data);
    const ids = siteMediaIds(data);
    const rows = ids.length
      ? await this.prisma.storeMedia.findMany({
          where: { consumer_id: consumerId, id: { in: ids } },
        })
      : [];
    const choice = (row: { name: string; slug: string }) => ({
      name: row.name,
      slug: row.slug,
    });
    return {
      data,
      revision: revision(draft.data),
      media: Object.fromEntries(
        rows.map((row) => {
          const image = toStoreImage(row, this.config.cloudinaryCloudName);
          return [row.id, { url: image.url, alt: row.alt }];
        }),
      ),
      status: store.status,
      host: domain?.hostname ?? null,
      published_at: published?.published_at ?? null,
      has_unpublished_changes:
        !published ||
        stableJson(data) !== stableJson(normalised(published.data)),
      categories: collections.categories
        .filter((row) => row.is_visible)
        .map(choice),
      tags: collections.tags.filter((row) => row.is_visible).map(choice),
    };
  }

  /** Saves the draft. Nothing visitors see changes until it is published. */
  async save(
    consumerId: number,
    dto: SaveSiteDto,
    actor: StoreActor & { permissions?: string[] } = {},
  ) {
    await this.store.ensureStore(consumerId);
    const checked = validateStorefrontData(trimmed(dto.data));
    if (!checked.ok) throw new BadRequestException(checked.message);
    const data = checked.data as unknown as Record<string, unknown>;
    if (Buffer.byteLength(JSON.stringify(data)) > SITE_MAX_BYTES) {
      throw new BadRequestException(
        'The site content is too large. Shorten some of the text.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const draft = await tx.storefrontVersion.findFirstOrThrow({
        where: { consumer_id: consumerId, status: 'DRAFT' },
      });
      if (revision(draft.data) !== dto.base_revision) {
        throw new ConflictException(SITE_CHANGED);
      }
      const before = normalised(draft.data);
      const changed = [
        ...new Set([...Object.keys(before), ...Object.keys(data)]),
      ].filter((key) => stableJson(before[key]) !== stableJson(data[key]));
      const held = actor.permissions ?? [];
      if (
        changed.includes('seo') &&
        !held.includes(GroupPermission.onlineStoreSeo)
      ) {
        throw new ForbiddenException(SITE_NEEDS_SEO);
      }
      if (
        changed.some((key) => key !== 'seo') &&
        !held.includes(GroupPermission.onlineStoreStorefrontEdit)
      ) {
        throw new ForbiddenException(SITE_NEEDS_EDIT);
      }
      const ids = siteMediaIds(data);
      if (ids.length) {
        const found = await tx.storeMedia.count({
          where: { consumer_id: consumerId, id: { in: ids } },
        });
        if (found !== ids.length) {
          throw new BadRequestException('A picture is no longer available.');
        }
      }
      if (!changed.length) return;
      await tx.storefrontVersion.update({
        where: { id: draft.id },
        data: {
          data: data as Prisma.InputJsonValue,
          created_by: actor.userId ?? null,
        },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'site.saved',
        entity: 'storefront_version',
        entityId: draft.id,
        diff: { changed },
      });
    });
    return this.get(consumerId);
  }

  /** The live version and the ones it replaced, newest first */
  async versions(consumerId: number) {
    await this.store.ensureStore(consumerId);
    const rows = await this.prisma.storefrontVersion.findMany({
      where: {
        consumer_id: consumerId,
        status: { in: ['PUBLISHED', 'ARCHIVED'] },
      },
      orderBy: [{ published_at: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        status: true,
        published_at: true,
        author: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      is_live: row.status === 'PUBLISHED',
      published_at: row.published_at,
      published_by: row.author?.name ?? null,
    }));
  }

  /** Copies an earlier version into the draft; it goes live only when published again */
  async restore(consumerId: number, versionId: number, actor: StoreActor = {}) {
    await this.store.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const version = await tx.storefrontVersion.findFirst({
        where: {
          id: versionId,
          consumer_id: consumerId,
          status: { in: ['PUBLISHED', 'ARCHIVED'] },
        },
      });
      if (!version) throw new NotFoundException('Version not found.');
      const checked = validateStorefrontData(version.data);
      if (!checked.ok) {
        throw new ConflictException('This version can no longer be restored.');
      }
      await tx.storefrontVersion.updateMany({
        where: { consumer_id: consumerId, status: 'DRAFT' },
        data: {
          data: checked.data as unknown as Prisma.InputJsonValue,
          created_by: actor.userId ?? null,
        },
      });
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'site.restored',
        entity: 'storefront_version',
        entityId: versionId,
      });
    });
    return this.get(consumerId);
  }
}
