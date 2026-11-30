import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorePublicService } from './store-public.service';
import { StoreImage, toStoreImage } from './store-image';
import {
  combineStock,
  sellableByVariant,
  stockInfo,
  StockInfo,
} from './store-stock';
import { money } from './store-quote';

export const PRODUCT_NOT_FOUND = 'Product not found.';
export const NO_REDIRECT = 'No redirect.';
const BAD_CURSOR = 'That page link is not valid.';
export const SITEMAP_PRODUCT_LIMIT = 5000;
export const GOES_WELL_WITH_MAX = 8;

export type ProductSort = 'newest' | 'price_asc' | 'price_desc';

/** What every catalogue call needs to know about the shop behind the signed host */
export interface LiveShop {
  consumerId: number;
  branchId: number;
  fewLeftThreshold: number;
}

interface CursorNewest {
  s: 'newest';
  t: string;
  id: number;
}
interface CursorPrice {
  s: 'price_asc' | 'price_desc';
  p: string;
  id: number;
}
type Cursor = CursorNewest | CursorPrice;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(raw: string, sort: ProductSort): Cursor {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      value?.s === sort &&
      Number.isInteger(value.id) &&
      (sort === 'newest'
        ? typeof value.t === 'string' && !Number.isNaN(Date.parse(value.t))
        : typeof value.p === 'string' && /^\d{1,8}(\.\d{1,2})?$/.test(value.p))
    ) {
      return value as Cursor;
    }
  } catch {
    // falls through to the plain message
  }
  throw new BadRequestException(BAD_CURSOR);
}

/** Escapes `%`, `_` and `\` so a visitor's text is matched literally by ILIKE */
export const likePattern = (text: string) =>
  `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const productInclude = {
  category: {
    select: {
      name: true,
      web: { select: { slug: true, is_visible: true } },
    },
  },
  variants: {
    orderBy: [{ is_default: 'desc' as const }, { id: 'asc' as const }],
    select: {
      id: true,
      name: true,
      sku: true,
      regular_price: true,
    },
  },
  tags: {
    select: {
      tag: {
        select: {
          name: true,
          web: { select: { slug: true, is_visible: true } },
        },
      },
    },
  },
  web: true,
  web_images: {
    orderBy: [{ position: 'asc' as const }, { id: 'asc' as const }],
    include: { media: true },
  },
} satisfies Prisma.ProductInclude;

type ProductRow = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

/**
 * The public catalogue (docs/online-store/storefront-api.md): only published products of a LIVE store, regular prices only,
 * stock from the shop's Online branch with the D-077 rule. Nothing here returns a cost, a wholesale price or an internal id
 * other than the ids the storefront needs to ask for a quote.
 */
@Injectable()
export class StoreCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publicStore: StorePublicService,
    private readonly config: ConfigService,
  ) {}

  /** The shop behind the signed host; anything but a LIVE store is the same 404 */
  async liveShop(host: string): Promise<LiveShop> {
    const resolved = await this.publicStore.resolve(host);
    if (resolved.status !== 'LIVE') {
      throw new NotFoundException('Store not found.');
    }
    const [branch, delivery] = await Promise.all([
      this.prisma.branch.findFirst({
        where: { consumer_id: resolved.shop_id, is_online: true },
        select: { id: true },
      }),
      this.prisma.storeDeliverySetting.findUnique({
        where: { consumer_id: resolved.shop_id },
        select: { few_left_threshold: true },
      }),
    ]);
    if (!branch) throw new NotFoundException('Store not found.');
    return {
      consumerId: resolved.shop_id,
      branchId: branch.id,
      fewLeftThreshold: delivery?.few_left_threshold ?? 5,
    };
  }

  private image(media: Parameters<typeof toStoreImage>[0]): StoreImage {
    return toStoreImage(media, this.config.cloudinaryCloudName);
  }

  async categories(host: string) {
    const shop = await this.liveShop(host);
    const rows = await this.prisma.categoryWeb.findMany({
      where: { consumer_id: shop.consumerId, is_visible: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: {
        cover: true,
        category: {
          select: {
            id: true,
            name: true,
            _count: {
              select: { products: { where: { web: { is_published: true } } } },
            },
          },
        },
      },
    });
    return rows
      .filter((row) => row.category._count.products > 0)
      .map((row) => ({
        id: row.category.id,
        slug: row.slug,
        name: row.category.name,
        cover: row.cover ? this.image(row.cover) : null,
        product_count: row.category._count.products,
        position: row.position,
      }))
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  }

  async tags(host: string) {
    const shop = await this.liveShop(host);
    const rows = await this.prisma.tagWeb.findMany({
      where: { consumer_id: shop.consumerId, is_visible: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: {
        cover: true,
        tag: {
          select: {
            id: true,
            name: true,
            _count: {
              select: {
                products: {
                  where: { product: { web: { is_published: true } } },
                },
              },
            },
          },
        },
      },
    });
    return rows
      .filter((row) => row.tag._count.products > 0)
      .map((row) => ({
        id: row.tag.id,
        slug: row.slug,
        name: row.tag.name,
        cover: row.cover ? this.image(row.cover) : null,
        product_count: row.tag._count.products,
        position: row.position,
      }))
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  }

  async list(
    host: string,
    query: {
      category?: string;
      tag?: string;
      q?: string;
      sort?: ProductSort;
      cursor?: string;
      limit?: number;
    },
  ) {
    const shop = await this.liveShop(host);
    const sort = query.sort ?? 'newest';
    const limit = Math.min(Math.max(query.limit ?? 24, 1), 48);
    const cursor = query.cursor ? decodeCursor(query.cursor, sort) : null;

    const filters: Prisma.Sql[] = [];
    if (query.category) {
      filters.push(Prisma.sql`AND EXISTS (
        SELECT 1 FROM category_web cw WHERE cw.category_id = p.category_id
          AND cw.consumer_id = ${shop.consumerId} AND cw.is_visible AND cw.slug = ${query.category})`);
    }
    if (query.tag) {
      filters.push(Prisma.sql`AND EXISTS (
        SELECT 1 FROM tag_on_products top JOIN tag_web tw ON tw.tag_id = top.tag_id
        WHERE top.product_id = p.id AND tw.consumer_id = ${shop.consumerId}
          AND tw.is_visible AND tw.slug = ${query.tag})`);
    }
    if (query.q) {
      const like = likePattern(query.q);
      filters.push(Prisma.sql`AND (
        p.name ILIKE ${like} ESCAPE '\\'
        OR p.code ILIKE ${like} ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.sku ILIKE ${like} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM tag_on_products top JOIN tags t ON t.id = top.tag_id
                   WHERE top.product_id = p.id AND t.name ILIKE ${like} ESCAPE '\\'))`);
    }
    if (cursor?.s === 'newest') {
      filters.push(
        Prisma.sql`AND (COALESCE(pw.published_at, pw.created_at), p.id) < (${cursor.t}::timestamp, ${cursor.id}::int)`,
      );
    } else if (cursor?.s === 'price_asc') {
      filters.push(
        Prisma.sql`AND (mp.min_price, p.id) > (${cursor.p}::numeric, ${cursor.id}::int)`,
      );
    } else if (cursor?.s === 'price_desc') {
      filters.push(
        Prisma.sql`AND (mp.min_price, p.id) < (${cursor.p}::numeric, ${cursor.id}::int)`,
      );
    }
    const order =
      sort === 'newest'
        ? Prisma.sql`ORDER BY COALESCE(pw.published_at, pw.created_at) DESC, p.id DESC`
        : sort === 'price_asc'
          ? Prisma.sql`ORDER BY mp.min_price ASC, p.id ASC`
          : Prisma.sql`ORDER BY mp.min_price DESC, p.id DESC`;

    const rows = await this.prisma.$queryRaw<
      { id: number; ts: Date; min_price: Prisma.Decimal }[]
    >(Prisma.sql`
      SELECT p.id, COALESCE(pw.published_at, pw.created_at) AS ts, mp.min_price
      FROM product_web pw
      JOIN products p ON p.id = pw.product_id
      JOIN LATERAL (SELECT MIN(v.regular_price) AS min_price FROM product_variants v WHERE v.product_id = p.id) mp ON mp.min_price IS NOT NULL
      WHERE pw.consumer_id = ${shop.consumerId} AND pw.is_published
      ${Prisma.join(filters, ' ')}
      ${order}
      LIMIT ${limit + 1}`);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const next_cursor =
      rows.length > limit && last
        ? encodeCursor(
            sort === 'newest'
              ? { s: 'newest', t: last.ts.toISOString(), id: last.id }
              : { s: sort, p: last.min_price.toString(), id: last.id },
          )
        : null;
    const items = await this.cards(
      shop,
      page.map((row) => row.id),
    );
    return { items, next_cursor };
  }

  async detail(host: string, slug: string) {
    const shop = await this.liveShop(host);
    const web = await this.prisma.productWeb.findUnique({
      where: { consumer_id_slug: { consumer_id: shop.consumerId, slug } },
      select: { product_id: true, is_published: true },
    });
    if (!web || !web.is_published) {
      throw new NotFoundException(PRODUCT_NOT_FOUND);
    }
    const [row] = await this.load(shop, [web.product_id]);
    if (!row || !row.variants.length) {
      throw new NotFoundException(PRODUCT_NOT_FOUND);
    }
    const sellable = await sellableByVariant(
      this.prisma,
      shop.branchId,
      row.variants.map((variant) => variant.id),
    );
    const card = this.card(row, sellable, shop.fewLeftThreshold);
    const productWeb = row.web!;
    const images = row.web_images.map((link) => ({
      ...this.image(link.media),
      alt: link.alt ?? link.media.alt,
      position: link.position,
      variant_id: link.variant_id,
    }));
    const description =
      productWeb.web_description?.trim() || row.description?.trim() || '';
    const wellIds = productWeb.goes_well_with
      .filter((id) => id !== row.id)
      .slice(0, GOES_WELL_WITH_MAX * 2);
    const well = (await this.cards(shop, wellIds)).slice(0, GOES_WELL_WITH_MAX);
    return {
      ...card,
      description,
      seo: {
        title: productWeb.seo_title?.trim() || row.name,
        description:
          productWeb.seo_description?.trim() || description.slice(0, 160),
      },
      images,
      variants: row.variants.map((variant) => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        price: money(Math.round(Number(variant.regular_price) * 100)),
        stock: stockInfo(sellable.get(variant.id) ?? 0, shop.fewLeftThreshold),
        image: this.variantImage(row, variant.id),
      })),
      size_chart: productWeb.size_chart_enabled
        ? (productWeb.size_chart as { cols: string[]; rows: string[][] } | null)
        : null,
      ask_for_size: productWeb.ask_for_size,
      tags: this.tagRefs(row),
      goes_well_with: well,
      updated_at: productWeb.updated_at.toISOString(),
    };
  }

  async sitemap(host: string) {
    const shop = await this.liveShop(host);
    const [products, categories, tags] = await Promise.all([
      this.prisma.productWeb.findMany({
        where: {
          consumer_id: shop.consumerId,
          is_published: true,
          product: { variants: { some: {} } },
        },
        orderBy: [{ published_at: 'desc' }, { id: 'desc' }],
        take: SITEMAP_PRODUCT_LIMIT,
        select: { slug: true, updated_at: true },
      }),
      this.prisma.categoryWeb.findMany({
        where: {
          consumer_id: shop.consumerId,
          is_visible: true,
          category: { products: { some: { web: { is_published: true } } } },
        },
        orderBy: { updated_at: 'desc' },
        select: { slug: true, updated_at: true },
      }),
      this.prisma.tagWeb.findMany({
        where: {
          consumer_id: shop.consumerId,
          is_visible: true,
          tag: {
            products: { some: { product: { web: { is_published: true } } } },
          },
        },
        orderBy: { updated_at: 'desc' },
        select: { slug: true, updated_at: true },
      }),
    ]);
    const out = (rows: { slug: string; updated_at: Date }[]) =>
      rows.map((row) => ({
        slug: row.slug,
        updated_at: row.updated_at.toISOString(),
      }));
    return {
      products: out(products),
      categories: out(categories),
      tags: out(tags),
    };
  }

  /** The current slug for an old one; the chain is kept collapsed on write, so one hop is enough */
  async redirect(host: string, entity: string, slug: string) {
    const shop = await this.liveShop(host);
    const kind = (
      { product: 'PRODUCT', category: 'CATEGORY', tag: 'TAG' } as const
    )[entity as 'product'];
    if (!kind) throw new NotFoundException(NO_REDIRECT);
    const row = await this.prisma.slugRedirect.findUnique({
      where: {
        consumer_id_entity_from_slug: {
          consumer_id: shop.consumerId,
          entity: kind,
          from_slug: slug,
        },
      },
    });
    if (!row) throw new NotFoundException(NO_REDIRECT);
    const live =
      kind === 'PRODUCT'
        ? await this.prisma.productWeb.findFirst({
            where: {
              consumer_id: shop.consumerId,
              slug: row.to_slug,
              is_published: true,
            },
            select: { id: true },
          })
        : kind === 'CATEGORY'
          ? await this.prisma.categoryWeb.findFirst({
              where: {
                consumer_id: shop.consumerId,
                slug: row.to_slug,
                is_visible: true,
              },
              select: { id: true },
            })
          : await this.prisma.tagWeb.findFirst({
              where: {
                consumer_id: shop.consumerId,
                slug: row.to_slug,
                is_visible: true,
              },
              select: { id: true },
            });
    if (!live) throw new NotFoundException(NO_REDIRECT);
    return { to_slug: row.to_slug };
  }

  // ----------------------------------------------------------------- cards

  private async load(shop: LiveShop, ids: number[]): Promise<ProductRow[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({
      where: {
        id: { in: ids },
        consumer_id: shop.consumerId,
        web: { is_published: true },
      },
      include: productInclude,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row && row.variants.length ? [row] : [];
    });
  }

  private async cards(shop: LiveShop, ids: number[]) {
    const rows = await this.load(shop, ids);
    const sellable = await sellableByVariant(
      this.prisma,
      shop.branchId,
      rows.flatMap((row) => row.variants.map((variant) => variant.id)),
    );
    return rows.map((row) => this.card(row, sellable, shop.fewLeftThreshold));
  }

  private card(
    row: ProductRow,
    sellable: Map<number, number>,
    threshold: number,
  ) {
    const prices = row.variants.map((variant) =>
      Math.round(Number(variant.regular_price) * 100),
    );
    const infos: StockInfo[] = row.variants.map((variant) =>
      stockInfo(sellable.get(variant.id) ?? 0, threshold),
    );
    const category = row.category?.web?.is_visible
      ? { slug: row.category.web.slug, name: row.category.name }
      : null;
    const main = row.web_images[0];
    return {
      id: row.id,
      slug: row.web!.slug,
      name: row.name,
      category,
      price_from: money(Math.min(...prices)),
      price_to: money(Math.max(...prices)),
      image: main
        ? { ...this.image(main.media), alt: main.alt ?? main.media.alt }
        : null,
      stock: combineStock(infos),
      has_variants: row.variants.length > 1,
    };
  }

  private variantImage(row: ProductRow, variantId: number): StoreImage | null {
    const link = row.web_images.find((image) => image.variant_id === variantId);
    return link
      ? { ...this.image(link.media), alt: link.alt ?? link.media.alt }
      : null;
  }

  private tagRefs(row: ProductRow) {
    return row.tags
      .filter((entry) => entry.tag.web?.is_visible)
      .map((entry) => ({ slug: entry.tag.web!.slug, name: entry.tag.name }));
  }
}
