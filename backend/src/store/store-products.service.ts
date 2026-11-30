import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FeatureService } from '../common/features/feature.service';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { toStoreImage } from './store-image';
import {
  ListStoreProductsDto,
  SaveStoreProductDto,
} from './store-products.dto';
import { writeStoreAudit } from './store-provisioning';
import type { StoreActor } from './store.service';
import { StoreService } from './store.service';
import { cleanSlug, firstFreeSlug, slugify } from './store-slug';
import { sellableByVariant } from './store-stock';
import {
  claimSlug,
  ensureProductCollections,
  lockStore,
  recordSlugChange,
} from './store-web';

export const SLUG_TAKEN = 'Another product already uses this web address.';
export const PRICE_NEEDS_PUBLISH =
  'You need the Publish permission to change website prices.';
const SIZE_CHART_BAD =
  'The size chart needs 1 to 8 columns, up to 30 rows with one value per column, and short values.';

const num = (value: Prisma.Decimal) => Number(value);

/** Up to three names for a message, then how many more */
const names = (list: string[]) => {
  const shown = list
    .slice(0, 3)
    .map((name) => (name.length > 30 ? `${name.slice(0, 29)}…` : name));
  const more = list.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** A size chart as the storefront draws it: short strings, every row as wide as the header */
export function readSizeChart(value: { cols: unknown; rows: unknown }): {
  cols: string[];
  rows: string[][];
} {
  const cell = (text: unknown): text is string =>
    typeof text === 'string' && text.length <= 40;
  const { cols, rows } = value;
  if (
    !Array.isArray(cols) ||
    cols.length < 1 ||
    cols.length > 8 ||
    !cols.every(cell) ||
    !Array.isArray(rows) ||
    rows.length > 30 ||
    !rows.every(
      (row) =>
        Array.isArray(row) && row.length === cols.length && row.every(cell),
    )
  ) {
    throw new BadRequestException(SIZE_CHART_BAD);
  }
  return {
    cols: cols.map((text) => text.trim()),
    rows: (rows as string[][]).map((row) => row.map((text) => text.trim())),
  };
}

/**
 * The shop's side of product publishing (docs/online-store/PLAN.md sections 5, 7): which products are on the website and
 * how each looks there. Everything is scoped to the signed-in shop. Products stay in `products`; only web fields are
 * written here, so nothing in the POS changes.
 */
@Injectable()
export class StoreProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    private readonly features: FeatureService,
    private readonly config: ConfigService,
  ) {}

  async list(consumerId: number, query: ListStoreProductsDto) {
    await this.store.ensureStore(consumerId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const published: Prisma.ProductWhereInput = {
      web: { is: { is_published: true } },
    };
    const where: Prisma.ProductWhereInput = {
      consumer_id: consumerId,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
              {
                variants: {
                  some: { sku: { contains: search, mode: 'insensitive' } },
                },
              },
            ],
          }
        : {}),
      ...(query.state === 'published' ? published : {}),
      ...(query.state === 'unpublished' ? { NOT: published } : {}),
    };
    const [rows, total, all, onWeb] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          category: { select: { id: true, name: true } },
          variants: { include: { web_price: true }, orderBy: { id: 'asc' } },
          web: true,
          web_images: {
            include: { media: true },
            orderBy: [{ position: 'asc' }, { id: 'asc' }],
            take: 1,
          },
        },
      }),
      this.prisma.product.count({ where }),
      this.prisma.product.count({ where: { consumer_id: consumerId } }),
      this.prisma.product.count({
        where: { consumer_id: consumerId, ...published },
      }),
    ]);
    const stock = await this.sellable(
      consumerId,
      rows.flatMap((row) => row.variants.map((variant) => variant.id)),
    );
    return {
      items: rows.map((row) => {
        const prices = row.variants.map((variant) =>
          num(variant.web_price?.price ?? variant.regular_price),
        );
        const image = row.web_images[0];
        return {
          id: row.id,
          name: row.name,
          code: row.code,
          category: row.category,
          variant_count: row.variants.length,
          price_from: prices.length ? Math.min(...prices) : null,
          price_to: prices.length ? Math.max(...prices) : null,
          has_web_price: row.variants.some((variant) => variant.web_price),
          stock: row.variants.reduce(
            (sum, variant) => sum + (stock.get(variant.id) ?? 0),
            0,
          ),
          is_published: row.web?.is_published ?? false,
          slug: row.web?.slug ?? null,
          image: image ? this.image(image.media).url : null,
        };
      }),
      total,
      page,
      limit,
      counts: { published: onWeb, not_published: all - onWeb },
      product_limit: await this.productLimit(consumerId),
      host: await this.primaryHost(consumerId),
    };
  }

  async detail(consumerId: number, productId: number) {
    await this.store.ensureStore(consumerId);
    const row = await this.prisma.product.findFirst({
      where: { id: productId, consumer_id: consumerId },
      include: {
        category: { select: { id: true, name: true } },
        tags: { select: { tag: { select: { id: true, name: true } } } },
        variants: {
          include: { web_price: true },
          orderBy: [{ is_default: 'desc' }, { id: 'asc' }],
        },
        web: true,
        web_images: {
          include: { media: true },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!row) throw new NotFoundException('Product not found.');
    const stock = await this.sellable(
      consumerId,
      row.variants.map((variant) => variant.id),
    );
    const wellIds = row.web?.goes_well_with ?? [];
    const well = wellIds.length
      ? await this.prisma.product.findMany({
          where: { id: { in: wellIds }, consumer_id: consumerId },
          select: { id: true, name: true },
        })
      : [];
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      category: row.category,
      tags: row.tags.map((entry) => entry.tag),
      is_published: row.web?.is_published ?? false,
      published_at: row.web?.published_at ?? null,
      slug: row.web?.slug ?? null,
      suggested_slug: row.web?.slug ?? slugify(row.name),
      web_description: row.web?.web_description ?? null,
      seo_title: row.web?.seo_title ?? null,
      seo_description: row.web?.seo_description ?? null,
      size_chart_enabled: row.web?.size_chart_enabled ?? false,
      size_chart: row.web?.size_chart ?? null,
      ask_for_size: row.web?.ask_for_size ?? false,
      goes_well_with: wellIds.flatMap(
        (id) => well.find((product) => product.id === id) ?? [],
      ),
      variants: row.variants.map((variant) => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        regular_price: num(variant.regular_price),
        web_price: variant.web_price ? num(variant.web_price.price) : null,
        stock: stock.get(variant.id) ?? 0,
      })),
      images: row.web_images.map((link) => ({
        media_id: link.media_id,
        url: this.image(link.media).url,
        url_template: this.image(link.media).url_template,
        alt: link.alt,
        variant_id: link.variant_id,
      })),
      host: await this.primaryHost(consumerId),
    };
  }

  /**
   * Saves the web fields of one product. They are live as soon as saved when the product is published. A changed web
   * address keeps the old one working. Changing a website price needs the publish permission, because it changes what
   * the shop charges.
   */
  async save(
    consumerId: number,
    productId: number,
    dto: SaveStoreProductDto,
    actor: StoreActor & { canPublish?: boolean } = {},
  ) {
    await this.store.ensureStore(consumerId);
    const chart = dto.size_chart
      ? readSizeChart(dto.size_chart)
      : dto.size_chart;
    await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const product = await tx.product.findFirst({
        where: { id: productId, consumer_id: consumerId },
        select: {
          id: true,
          name: true,
          web: true,
          variants: { select: { id: true, web_price: true } },
        },
      });
      if (!product) throw new NotFoundException('Product not found.');
      const changed: string[] = [];

      let slug = product.web?.slug;
      if (dto.slug !== undefined) {
        const wanted = cleanSlug(dto.slug);
        if (!wanted) {
          throw new BadRequestException(
            'The web address needs at least one letter or number.',
          );
        }
        if (wanted !== slug) {
          const owner = await tx.productWeb.findUnique({
            where: {
              consumer_id_slug: { consumer_id: consumerId, slug: wanted },
            },
            select: { product_id: true },
          });
          if (owner) throw new ConflictException(SLUG_TAKEN);
          // Only an address visitors could have seen needs to keep working
          if (product.web?.published_at) {
            await recordSlugChange(
              tx,
              consumerId,
              'PRODUCT',
              product.web.slug,
              wanted,
            );
          } else {
            await claimSlug(tx, consumerId, 'PRODUCT', wanted);
          }
          slug = wanted;
          changed.push('slug');
        }
      }
      slug ??= await this.newSlug(tx, consumerId, product.name);

      if (dto.goes_well_with?.length) {
        const found = await tx.product.count({
          where: { consumer_id: consumerId, id: { in: dto.goes_well_with } },
        });
        if (
          found !== dto.goes_well_with.length ||
          dto.goes_well_with.includes(productId)
        ) {
          throw new BadRequestException(
            'Choose other products of your shop for "Goes well with".',
          );
        }
      }

      const fields = {
        slug,
        web_description: dto.web_description,
        seo_title: dto.seo_title,
        seo_description: dto.seo_description,
        size_chart_enabled: dto.size_chart_enabled,
        size_chart:
          chart === undefined
            ? undefined
            : chart === null
              ? Prisma.DbNull
              : chart,
        ask_for_size: dto.ask_for_size,
        goes_well_with: dto.goes_well_with,
      };
      changed.push(
        ...Object.entries(fields)
          .filter(([key, value]) => key !== 'slug' && value !== undefined)
          .map(([key]) => key),
      );
      await tx.productWeb.upsert({
        where: { product_id: productId },
        create: { ...fields, consumer_id: consumerId, product_id: productId },
        // `updated_at` also moves when only pictures or prices changed (the sitemap reads it)
        update: { ...fields, updated_at: new Date() },
      });

      if (dto.prices) {
        const variants = new Map(product.variants.map((v) => [v.id, v]));
        for (const price of dto.prices) {
          const variant = variants.get(price.variant_id);
          if (!variant) {
            throw new BadRequestException(
              'That variant does not belong to this product.',
            );
          }
          const before = variant.web_price
            ? num(variant.web_price.price)
            : null;
          if (before === price.web_price) continue;
          if (!actor.canPublish) {
            throw new ForbiddenException(PRICE_NEEDS_PUBLISH);
          }
          if (price.web_price === null) {
            await tx.variantWebPrice.delete({
              where: { variant_id: variant.id },
            });
          } else {
            await tx.variantWebPrice.upsert({
              where: { variant_id: variant.id },
              create: {
                variant_id: variant.id,
                consumer_id: consumerId,
                price: price.web_price,
              },
              update: { price: price.web_price },
            });
          }
          changed.push(`price:${variant.id}`);
        }
      }

      if (dto.images) {
        const mediaIds = dto.images.map((image) => image.media_id);
        const found = await tx.storeMedia.count({
          where: { consumer_id: consumerId, id: { in: mediaIds } },
        });
        if (found !== mediaIds.length) {
          throw new BadRequestException('A picture is no longer available.');
        }
        const own = new Set(product.variants.map((variant) => variant.id));
        if (
          dto.images.some(
            (image) => image.variant_id && !own.has(image.variant_id),
          )
        ) {
          throw new BadRequestException(
            'That variant does not belong to this product.',
          );
        }
        await tx.productWebImage.deleteMany({
          where: { consumer_id: consumerId, product_id: productId },
        });
        await tx.productWebImage.createMany({
          data: dto.images.map((image, position) => ({
            consumer_id: consumerId,
            product_id: productId,
            media_id: image.media_id,
            position,
            alt: image.alt?.trim() || null,
            variant_id: image.variant_id ?? null,
          })),
        });
        changed.push('images');
      }

      await writeStoreAudit(tx, {
        consumerId,
        userId: actor.userId,
        ip: actor.ip,
        action: 'product_web.saved',
        entity: 'product',
        entityId: productId,
        diff: { changed },
      });
    });
    return this.detail(consumerId, productId);
  }

  /**
   * Puts products on the website, all or none. A product needs a category (INV-14W) and a variant, and the plan may cap
   * how many can be published at once.
   */
  async publish(
    consumerId: number,
    productIds: number[],
    actor: StoreActor = {},
  ) {
    await this.store.ensureStore(consumerId);
    const limit = await this.productLimit(consumerId);
    const count = await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const products = await tx.product.findMany({
        where: { consumer_id: consumerId, id: { in: productIds } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          name: true,
          category_id: true,
          web: { select: { is_published: true } },
          _count: { select: { variants: true } },
        },
      });
      if (products.length !== productIds.length) {
        throw new NotFoundException('Product not found.');
      }
      const noCategory = products.filter((p) => p.category_id === null);
      if (noCategory.length) {
        throw new BadRequestException(
          `Give these a category before publishing: ${names(noCategory.map((p) => p.name))}.`,
        );
      }
      const noVariant = products.filter((p) => p._count.variants === 0);
      if (noVariant.length) {
        throw new BadRequestException(
          `These have no variant to sell: ${names(noVariant.map((p) => p.name))}.`,
        );
      }
      const fresh = products.filter((p) => !p.web?.is_published);
      if (limit !== null && fresh.length) {
        const already = await tx.product.count({
          where: {
            consumer_id: consumerId,
            web: { is: { is_published: true } },
          },
        });
        if (already + fresh.length > limit) {
          throw new ConflictException(
            `Your plan allows ${limit} products on the website and ${already} are there now.`,
          );
        }
      }
      const now = new Date();
      for (const product of fresh) {
        const slug = product.web
          ? undefined
          : await this.newSlug(tx, consumerId, product.name);
        if (slug === undefined) {
          await tx.productWeb.update({
            where: { product_id: product.id },
            data: { is_published: true, published_at: now },
          });
        } else {
          await tx.productWeb.create({
            data: {
              consumer_id: consumerId,
              product_id: product.id,
              slug,
              is_published: true,
              published_at: now,
            },
          });
        }
        await writeStoreAudit(tx, {
          consumerId,
          userId: actor.userId,
          ip: actor.ip,
          action: 'product.published',
          entity: 'product',
          entityId: product.id,
        });
      }
      await ensureProductCollections(tx, consumerId, productIds);
      return fresh.length;
    });
    return { published: count };
  }

  /** Takes products off the website. Their web fields and address are kept for the next time. */
  async unpublish(
    consumerId: number,
    productIds: number[],
    actor: StoreActor = {},
  ) {
    await this.store.ensureStore(consumerId);
    const count = await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, consumerId);
      const found = await tx.product.count({
        where: { consumer_id: consumerId, id: { in: productIds } },
      });
      if (found !== productIds.length) {
        throw new NotFoundException('Product not found.');
      }
      const live = await tx.productWeb.findMany({
        where: {
          consumer_id: consumerId,
          product_id: { in: productIds },
          is_published: true,
        },
        select: { product_id: true },
      });
      for (const row of live) {
        await tx.productWeb.update({
          where: { product_id: row.product_id },
          data: { is_published: false },
        });
        await writeStoreAudit(tx, {
          consumerId,
          userId: actor.userId,
          ip: actor.ip,
          action: 'product.unpublished',
          entity: 'product',
          entityId: row.product_id,
        });
      }
      return live.length;
    });
    return { unpublished: count };
  }

  /** The plan's cap on published products; null = no cap (a plan that names no cap has none) */
  private async productLimit(consumerId: number): Promise<number | null> {
    const feature = (await this.features.list(consumerId)).find(
      (entry) => entry.key === FEATURE_KEYS.onlineStoreProducts,
    );
    return feature?.limit ?? null;
  }

  private async newSlug(
    tx: Prisma.TransactionClient,
    consumerId: number,
    name: string,
  ): Promise<string> {
    const taken = new Set(
      (
        await tx.productWeb.findMany({
          where: { consumer_id: consumerId },
          select: { slug: true },
        })
      ).map((row) => row.slug),
    );
    const slug = firstFreeSlug(slugify(name), taken);
    await claimSlug(tx, consumerId, 'PRODUCT', slug);
    return slug;
  }

  private async sellable(consumerId: number, variantIds: number[]) {
    const branch = await this.prisma.branch.findFirst({
      where: { consumer_id: consumerId, is_online: true },
      select: { id: true },
    });
    return branch && variantIds.length
      ? sellableByVariant(this.prisma, branch.id, variantIds)
      : new Map<number, number>();
  }

  private async primaryHost(consumerId: number): Promise<string | null> {
    const domain = await this.prisma.storeDomain.findFirst({
      where: { consumer_id: consumerId, is_primary: true },
      select: { hostname: true },
    });
    return domain?.hostname ?? null;
  }

  private image(media: Parameters<typeof toStoreImage>[0]) {
    return toStoreImage(media, this.config.cloudinaryCloudName);
  }
}
