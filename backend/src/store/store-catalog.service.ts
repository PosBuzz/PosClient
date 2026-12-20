import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SlugEntity } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { STORE_NOT_FOUND, StorePublicService } from './store-public.service';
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
export const SLUG_PARAM_MAX = 200;
const INT_MAX = 2147483647;

/** A slug from the path: anything the database could not even compare is simply not a slug of ours */
export const isSlugText = (slug: string) =>
  // eslint-disable-next-line no-control-regex
  slug.length <= SLUG_PARAM_MAX && !/[\u0000-\u001f\u007f]/.test(slug);

/**
 * The only products the public ever sees: this shop's, published by this shop, with at least one variant to sell.
 * Everything that lists, counts or links products goes through this.
 */
export const publishedProduct = (consumerId: number) =>
  ({
    consumer_id: consumerId,
    variants: { some: {} },
    web: { is: { consumer_id: consumerId, is_published: true } },
  }) satisfies Prisma.ProductWhereInput;

const REDIRECT_KINDS = new Map<string, SlugEntity>([
  ['product', 'PRODUCT'],
  ['category', 'CATEGORY'],
  ['tag', 'TAG'],
]);

export type ProductSort = 'newest' | 'price_asc' | 'price_desc';

type MediaRecord = Parameters<typeof toStoreImage>[0] & {
  consumer_id: number;
};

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

/** Exactly what `toISOString` writes: anything looser could be read by JavaScript and refused by the database */
const isIsoInstant = (value: unknown): boolean =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function decodeCursor(raw: string, sort: ProductSort): Cursor {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      value?.s === sort &&
      Number.isInteger(value.id) &&
      value.id > 0 &&
      value.id <= INT_MAX &&
      (sort === 'newest'
        ? isIsoInstant(value.t)
        : typeof value.p === 'string' && /^\d{1,8}(\.\d{1,2})?$/.test(value.p))
    ) {
      return value as Cursor;
    }
  } catch {
    // falls through to the plain message
  }
  throw new BadRequestException(BAD_CURSOR);
}

/** What the website charges for a variant: the shop's website price when it set one, else the regular price */
export const webPrice = (
  consumerId: number,
  variant: {
    regular_price: Prisma.Decimal;
    web_price?: { consumer_id: number; price: Prisma.Decimal } | null;
  },
): Prisma.Decimal =>
  variant.web_price?.consumer_id === consumerId
    ? variant.web_price.price
    : variant.regular_price;

/** Escapes `%`, `_` and `\` so a visitor's text is matched literally by ILIKE */
export const likePattern = (text: string) =>
  `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const productInclude = {
  category: {
    select: {
      name: true,
      web: { select: { consumer_id: true, slug: true, is_visible: true } },
    },
  },
  variants: {
    orderBy: [{ is_default: 'desc' as const }, { id: 'asc' as const }],
    select: {
      id: true,
      name: true,
      sku: true,
      regular_price: true,
      web_price: { select: { consumer_id: true, price: true } },
      sale_unit: { select: { allow_decimals: true } },
    },
  },
  tags: {
    select: {
      tag: {
        select: {
          name: true,
          web: { select: { consumer_id: true, slug: true, is_visible: true } },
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
/** Only the two documented fields of a stored chart, and only when it has the documented shape */
function sizeChart(
  value: Prisma.JsonValue,
): { cols: string[]; rows: string[][] } | null {
  const chart = value as { cols?: unknown; rows?: unknown } | null;
  const strings = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((item) => typeof item === 'string');
  return chart &&
    strings(chart.cols) &&
    Array.isArray(chart.rows) &&
    chart.rows.every(strings)
    ? { cols: chart.cols, rows: chart.rows }
    : null;
}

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
      throw new NotFoundException(STORE_NOT_FOUND);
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
    if (!branch) throw new NotFoundException(STORE_NOT_FOUND);
    return {
      consumerId: resolved.shop_id,
      branchId: branch.id,
      fewLeftThreshold: delivery?.few_left_threshold ?? 5,
    };
  }

  private image(media: Parameters<typeof toStoreImage>[0]): StoreImage {
    return toStoreImage(media, this.config.cloudinaryCloudName);
  }

  /** Visible categories that have something published, by position then name */
  async categories(host: string) {
    const shop = await this.liveShop(host);
    const product = publishedProduct(shop.consumerId);
    const rows = await this.prisma.categoryWeb.findMany({
      where: {
        consumer_id: shop.consumerId,
        is_visible: true,
        category: { consumer_id: shop.consumerId },
      },
      include: {
        cover: true,
        category: {
          select: {
            id: true,
            name: true,
            _count: { select: { products: { where: product } } },
          },
        },
      },
    });
    return this.collections(
      shop,
      rows.map((row) => ({
        ...row,
        target: row.category,
        count: row.category._count.products,
      })),
    );
  }

  /** The same rules as categories */
  async tags(host: string) {
    const shop = await this.liveShop(host);
    const product = publishedProduct(shop.consumerId);
    const rows = await this.prisma.tagWeb.findMany({
      where: {
        consumer_id: shop.consumerId,
        is_visible: true,
        tag: { consumer_id: shop.consumerId },
      },
      include: {
        cover: true,
        tag: {
          select: {
            id: true,
            name: true,
            _count: { select: { products: { where: { product } } } },
          },
        },
      },
    });
    return this.collections(
      shop,
      rows.map((row) => ({
        ...row,
        target: row.tag,
        count: row.tag._count.products,
      })),
    );
  }

  private collections(
    shop: LiveShop,
    rows: Array<{
      slug: string;
      position: number;
      cover: MediaRecord | null;
      target: { id: number; name: string };
      count: number;
    }>,
  ) {
    return rows
      .filter((row) => row.count > 0)
      .sort(
        (a, b) =>
          a.position - b.position || a.target.name.localeCompare(b.target.name),
      )
      .map((row) => ({
        id: row.target.id,
        slug: row.slug,
        name: row.target.name,
        cover:
          row.cover && row.cover.consumer_id === shop.consumerId
            ? this.image(row.cover)
            : null,
        product_count: row.count,
        position: row.position,
      }));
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
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.sku ILIKE ${like} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM tag_on_products top
                   JOIN tags t ON t.id = top.tag_id
                   JOIN tag_web tw ON tw.tag_id = t.id
                   WHERE top.product_id = p.id AND tw.consumer_id = ${shop.consumerId}
                     AND tw.is_visible AND t.name ILIKE ${like} ESCAPE '\\'))`);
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
      JOIN LATERAL (
        SELECT MIN(COALESCE(vwp.price, v.regular_price)) AS min_price
        FROM product_variants v
        LEFT JOIN variant_web_prices vwp ON vwp.variant_id = v.id AND vwp.consumer_id = ${shop.consumerId}
        WHERE v.product_id = p.id
      ) mp ON mp.min_price IS NOT NULL
      WHERE pw.consumer_id = ${shop.consumerId} AND p.consumer_id = ${shop.consumerId}
        AND pw.is_published
      ${filters.length ? Prisma.join(filters, ' ') : Prisma.empty}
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
    const web = isSlugText(slug)
      ? await this.prisma.productWeb.findUnique({
          where: { consumer_id_slug: { consumer_id: shop.consumerId, slug } },
          select: { product_id: true, is_published: true },
        })
      : null;
    if (!web || !web.is_published) {
      throw new NotFoundException(PRODUCT_NOT_FOUND);
    }
    const [row] = await this.load(shop, [web.product_id]);
    if (!row) {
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
    const wellIds = productWeb.goes_well_with.filter((id) => id !== row.id);
    const picked = (await this.cards(shop, wellIds)).slice(
      0,
      GOES_WELL_WITH_MAX,
    );
    // The owner's picks come first; what is left of the row is filled with products like this one
    const filled =
      picked.length < GOES_WELL_WITH_MAX
        ? await this.similar(
            shop,
            row,
            GOES_WELL_WITH_MAX - picked.length,
            picked.map((card) => card.id),
          )
        : [];
    const well = [...picked, ...filled];
    return {
      ...card,
      description,
      seo: {
        title: productWeb.seo_title?.trim() || row.name,
        description:
          productWeb.seo_description?.trim() ||
          Array.from(description).slice(0, 160).join(''),
      },
      images,
      variants: row.variants.map((variant) => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        price: money(
          Math.round(Number(webPrice(shop.consumerId, variant)) * 100),
        ),
        stock: stockInfo(
          sellable.get(variant.id) ?? 0,
          shop.fewLeftThreshold,
          variant.sale_unit.allow_decimals,
        ),
        ...(variant.sale_unit.allow_decimals ? { qty_step: 0.5 } : {}),
        image: this.variantImage(row, variant.id),
      })),
      size_chart: productWeb.size_chart_enabled
        ? sizeChart(productWeb.size_chart)
        : null,
      ask_for_size: productWeb.ask_for_size,
      tags: this.tagRefs(row),
      goes_well_with: well,
      goes_well_with_source: picked.length ? 'manual' : 'auto',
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
          product: publishedProduct(shop.consumerId),
        },
        orderBy: [
          { published_at: { sort: 'desc', nulls: 'last' } },
          { id: 'desc' },
        ],
        take: SITEMAP_PRODUCT_LIMIT,
        select: { slug: true, updated_at: true },
      }),
      this.prisma.categoryWeb.findMany({
        where: {
          consumer_id: shop.consumerId,
          is_visible: true,
          category: {
            consumer_id: shop.consumerId,
            products: { some: publishedProduct(shop.consumerId) },
          },
        },
        orderBy: { updated_at: 'desc' },
        select: { slug: true, updated_at: true },
      }),
      this.prisma.tagWeb.findMany({
        where: {
          consumer_id: shop.consumerId,
          is_visible: true,
          tag: {
            consumer_id: shop.consumerId,
            products: { some: { product: publishedProduct(shop.consumerId) } },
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
    const kind = REDIRECT_KINDS.get(entity);
    const row =
      kind && isSlugText(slug)
        ? await this.prisma.slugRedirect.findUnique({
            where: {
              consumer_id_entity_from_slug: {
                consumer_id: shop.consumerId,
                entity: kind,
                from_slug: slug,
              },
            },
          })
        : null;
    // A redirect only points somewhere the visitor may go
    if (!row || !(await this.isLiveSlug(shop, row.entity, row.to_slug))) {
      throw new NotFoundException(NO_REDIRECT);
    }
    return { to_slug: row.to_slug };
  }

  private async isLiveSlug(shop: LiveShop, kind: SlugEntity, slug: string) {
    const consumer_id = shop.consumerId;
    if (kind === 'PRODUCT') {
      return !!(await this.prisma.productWeb.findFirst({
        where: {
          consumer_id,
          slug,
          is_published: true,
          product: publishedProduct(consumer_id),
        },
        select: { id: true },
      }));
    }
    const where = { consumer_id, slug, is_visible: true };
    const found =
      kind === 'CATEGORY'
        ? await this.prisma.categoryWeb.findFirst({
            where,
            select: { id: true },
          })
        : await this.prisma.tagWeb.findFirst({ where, select: { id: true } });
    return !!found;
  }

  /**
   * Published products that are in stock and like `row`: the same category first, then those that share a tag, newest first.
   * Used only when the owner picked nothing by hand.
   */
  private async similar(
    shop: LiveShop,
    row: ProductRow,
    limit: number,
    skip: number[],
  ) {
    const tagIds = (
      await this.prisma.tagOnProduct.findMany({
        where: { product_id: row.id, tag: { consumer_id: shop.consumerId } },
        select: { tag_id: true },
      })
    ).map((link) => link.tag_id);
    const alike: Prisma.ProductWhereInput[] = [];
    if (row.category_id !== null) alike.push({ category_id: row.category_id });
    if (tagIds.length) {
      alike.push({ tags: { some: { tag_id: { in: tagIds } } } });
    }
    if (!alike.length) return [];
    // A few more than needed, since some are out of stock
    const found = await this.prisma.product.findMany({
      where: {
        ...publishedProduct(shop.consumerId),
        id: { notIn: [row.id, ...skip] },
        OR: alike,
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: limit * 3,
      select: { id: true, category_id: true },
    });
    const sameCategory = (id: number) =>
      found.find((item) => item.id === id)?.category_id === row.category_id;
    const ranked = [
      ...found.filter((item) => sameCategory(item.id)),
      ...found.filter((item) => !sameCategory(item.id)),
    ].map((item) => item.id);
    const cards = await this.cards(shop, ranked);
    return cards
      .filter((card) => card.stock.status !== 'OUT_OF_STOCK')
      .slice(0, limit);
  }

  // ----------------------------------------------------------------- cards

  /**
   * The published products among `ids`, in that order. Pictures, category and tag web rows of any other shop are dropped
   * even though the invariants (INV-16) say there are none.
   */
  private async load(shop: LiveShop, ids: number[]): Promise<ProductRow[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids }, ...publishedProduct(shop.consumerId) },
      include: productInclude,
    });
    const mine = (row: { consumer_id: number } | null | undefined) =>
      row?.consumer_id === shop.consumerId;
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      return [
        {
          ...row,
          web_images: row.web_images.filter(
            (link) => mine(link) && mine(link.media),
          ),
          category: row.category && {
            ...row.category,
            web: mine(row.category.web) ? row.category.web : null,
          },
          tags: row.tags.filter((entry) => mine(entry.tag.web)),
        },
      ];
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
      Math.round(Number(webPrice(row.consumer_id, variant)) * 100),
    );
    const infos: StockInfo[] = row.variants.map((variant) =>
      stockInfo(
        sellable.get(variant.id) ?? 0,
        threshold,
        variant.sale_unit.allow_decimals,
      ),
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
      .sort((a, b) => a.tag.name.localeCompare(b.tag.name))
      .map((entry) => ({ slug: entry.tag.web!.slug, name: entry.tag.name }));
  }
}
