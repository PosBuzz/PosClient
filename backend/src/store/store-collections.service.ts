import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SlugEntity } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateCollectionDto } from './store-collections.dto';
import { toStoreImage } from './store-image';
import { writeStoreAudit } from './store-provisioning';
import { cleanSlug } from './store-slug';
import {
  claimSlug,
  ensureCollectionRows,
  lockStore,
  recordSlugChange,
} from './store-web';
import { StoreActor, StoreService } from './store.service';

export type CollectionKind = 'category' | 'tag';

const published: Prisma.ProductWhereInput = {
  web: { is: { is_published: true } },
};

/** How the shop's categories and tags appear on the website (PLAN 7, "Collections & tags") */
@Injectable()
export class StoreCollectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly config: ConfigService,
  ) {}

  /** Every category and tag of the shop with its web fields, in the order the website shows them */
  async list(consumerId: number) {
    await this.store.ensureStore(consumerId);
    await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const [categories, tags] = await Promise.all([
        tx.category.findMany({
          where: { consumer_id: consumerId, web: { is: null } },
          select: { id: true },
        }),
        tx.tag.findMany({
          where: { consumer_id: consumerId, web: { is: null } },
          select: { id: true },
        }),
      ]);
      await ensureCollectionRows(tx, consumerId, {
        categoryIds: categories.map((row) => row.id),
        tagIds: tags.map((row) => row.id),
      });
    });
    const [categories, tags] = await Promise.all([
      this.prisma.categoryWeb.findMany({
        where: { consumer_id: consumerId },
        include: {
          cover: true,
          category: {
            select: {
              name: true,
              _count: { select: { products: { where: published } } },
            },
          },
        },
      }),
      this.prisma.tagWeb.findMany({
        where: { consumer_id: consumerId },
        include: {
          cover: true,
          tag: {
            select: {
              name: true,
              _count: {
                select: { products: { where: { product: published } } },
              },
            },
          },
        },
      }),
    ]);
    return {
      categories: this.rows(
        categories.map((row) => ({
          ...row,
          id: row.category_id,
          name: row.category.name,
          count: row.category._count.products,
        })),
      ),
      tags: this.rows(
        tags.map((row) => ({
          ...row,
          id: row.tag_id,
          name: row.tag.name,
          count: row.tag._count.products,
        })),
      ),
    };
  }

  async update(
    consumerId: number,
    kind: CollectionKind,
    id: number,
    dto: UpdateCollectionDto,
    actor: StoreActor = {},
  ) {
    await this.store.ensureStore(consumerId);
    const entity: SlugEntity = kind === 'category' ? 'CATEGORY' : 'TAG';
    const missing =
      kind === 'category' ? 'Category not found.' : 'Tag not found.';
    await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const owned =
        kind === 'category'
          ? await tx.category.count({
              where: { id, consumer_id: consumerId },
            })
          : await tx.tag.count({ where: { id, consumer_id: consumerId } });
      if (!owned) throw new NotFoundException(missing);
      await ensureCollectionRows(tx, consumerId, {
        categoryIds: kind === 'category' ? [id] : [],
        tagIds: kind === 'tag' ? [id] : [],
      });
      const row =
        kind === 'category'
          ? await tx.categoryWeb.findUniqueOrThrow({
              where: { category_id: id },
            })
          : await tx.tagWeb.findUniqueOrThrow({ where: { tag_id: id } });

      let slug: string | undefined;
      if (dto.slug !== undefined) {
        const wanted = cleanSlug(dto.slug);
        if (!wanted) {
          throw new BadRequestException(
            'The web address needs at least one letter or number.',
          );
        }
        if (wanted !== row.slug) {
          const where = { consumer_id: consumerId, slug: wanted };
          const taken =
            kind === 'category'
              ? await tx.categoryWeb.count({ where })
              : await tx.tagWeb.count({ where });
          if (taken) {
            throw new ConflictException(
              `Another ${kind} already uses this web address.`,
            );
          }
          await recordSlugChange(tx, consumerId, entity, row.slug, wanted);
          await claimSlug(tx, consumerId, entity, wanted);
          slug = wanted;
        }
      }
      if (dto.cover_media_id) {
        const found = await tx.storeMedia.count({
          where: { id: dto.cover_media_id, consumer_id: consumerId },
        });
        if (!found) {
          throw new BadRequestException('A picture is no longer available.');
        }
      }
      const data = {
        slug,
        is_visible: dto.is_visible,
        position: dto.position,
        cover_media_id: dto.cover_media_id,
      };
      if (kind === 'category') {
        await tx.categoryWeb.update({ where: { category_id: id }, data });
      } else {
        await tx.tagWeb.update({ where: { tag_id: id }, data });
      }
      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: `${kind}_web.saved`,
        entity: kind,
        entityId: id,
        diff: { ...dto },
      });
    });
    return this.list(consumerId);
  }

  private rows(
    rows: Array<{
      id: number;
      name: string;
      slug: string;
      is_visible: boolean;
      position: number;
      cover: Parameters<typeof toStoreImage>[0] | null;
      count: number;
    }>,
  ) {
    return rows
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
      .map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        is_visible: row.is_visible,
        position: row.position,
        cover: row.cover
          ? {
              media_id: row.cover.id,
              url: toStoreImage(row.cover, this.config.cloudinaryCloudName).url,
            }
          : null,
        published_count: row.count,
      }));
  }
}
