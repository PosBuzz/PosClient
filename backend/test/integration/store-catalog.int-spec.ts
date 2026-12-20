import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ConfigService } from '../../src/config/config.service';
import { StoreCatalogService } from '../../src/store/store-catalog.service';
import { signStoreHost } from '../../src/store/store-host';
import { StorePublicService } from '../../src/store/store-public.service';
import { StoreQuoteService } from '../../src/store/store-quote.service';
import { StoreService } from '../../src/store/store.service';
import {
  createBatch,
  createCategory,
  createCustomer,
  createPromotion,
  createTenant,
  createVariant,
  seedPermissionCatalog,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { findViolations } from '../helpers/invariants';

const COST = 41.37;
const WHOLESALE = 73.19;
const DAY = 86_400_000;

describe('online store catalogue and quote (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let catalog: StoreCatalogService;
  let quotes: StoreQuoteService;
  let publicStore: StorePublicService;
  let store: StoreService;
  let consumers: ConsumerService;
  let secret: string;
  let n = 0;
  let visitor = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    catalog = get(StoreCatalogService);
    quotes = get(StoreQuoteService);
    publicStore = get(StorePublicService);
    store = get(StoreService);
    consumers = get(ConsumerService);
    secret = get(ConfigService).storeInternalSecret;
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  // ---------------------------------------------------------------- fixtures

  const clearCache = () =>
    context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();

  async function planWith(features: string[]) {
    n += 1;
    return db.plan.create({
      data: {
        name: `Catalogue plan ${n}`,
        price: 10,
        features: { create: features.map((feature_key) => ({ feature_key })) },
      },
    });
  }

  /** A shop with a LIVE web store and its Online branch */
  async function liveShop() {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    await consumers.update(id, {
      plan_id: (await planWith(['online_store'])).id,
    });
    await clearCache();
    await store.publish(id);
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: id, is_online: true },
    });
    const host = `${tenant.consumer.subdomain}.localhost`;
    return { tenant, id, host, branchId: online.id };
  }
  type Shop = Awaited<ReturnType<typeof liveShop>>;

  const category = async (
    shop: Shop,
    slug: string,
    over: { visible?: boolean; position?: number; name?: string } = {},
  ) => {
    const row = await createCategory(db, {
      consumer_id: shop.id,
      name: over.name ?? `Category ${slug}`,
    });
    await db.categoryWeb.create({
      data: {
        consumer_id: shop.id,
        category_id: row.id,
        slug,
        is_visible: over.visible ?? true,
        position: over.position ?? 0,
      },
    });
    return row;
  };

  const tag = async (
    shop: Shop,
    slug: string,
    name: string,
    visible = true,
  ) => {
    const row = await db.tag.create({ data: { consumer_id: shop.id, name } });
    await db.tagWeb.create({
      data: {
        consumer_id: shop.id,
        tag_id: row.id,
        slug,
        is_visible: visible,
      },
    });
    return row;
  };

  const media = (shop: Shop, publicId: string, alt = 'Alt') =>
    db.storeMedia.create({
      data: {
        consumer_id: shop.id,
        kind: 'PRODUCT',
        cloudinary_public_id: publicId,
        width: 800,
        height: 800,
        alt,
      },
    });

  interface ProductSpec {
    slug: string;
    categoryId: number;
    name?: string;
    published?: boolean;
    publishedAt?: Date;
    variants?: Array<{
      name?: string;
      price?: number;
      stock?: number;
      sku?: string;
    }>;
    tax?: number;
    taxMethod?: 'EXCLUSIVE' | 'INCLUSIVE';
    tags?: number[];
    web?: Record<string, unknown>;
    description?: string;
  }

  async function product(shop: Shop, spec: ProductSpec) {
    n += 1;
    const row = await db.product.create({
      data: {
        consumer_id: shop.id,
        name: spec.name ?? `Item ${spec.slug}`,
        code: `SECRETCODE${n}`,
        description: spec.description ?? 'Counter description',
        category_id: spec.categoryId,
        tax: spec.tax ?? 0,
        tax_method: spec.taxMethod ?? 'EXCLUSIVE',
        tags: spec.tags
          ? { create: spec.tags.map((tag_id) => ({ tag_id })) }
          : undefined,
      },
    });
    const variants = [];
    for (const [index, input] of (spec.variants ?? [{}]).entries()) {
      const variant = await createVariant(db, shop.tenant, {
        product_id: row.id,
        name: input.name ?? `V${index}`,
        regular_price: input.price ?? 500,
        wholesale_price: WHOLESALE,
        is_default: index === 0,
        ...(input.sku ? { sku: input.sku } : {}),
      });
      if ((input.stock ?? 10) > 0) {
        await createBatch(db, shop.tenant, {
          variant_id: variant.id,
          branch_id: shop.branchId,
          quantity: input.stock ?? 10,
          cost_price: COST,
        });
      }
      variants.push(variant);
    }
    const published = spec.published ?? true;
    await db.productWeb.create({
      data: {
        consumer_id: shop.id,
        product_id: row.id,
        slug: spec.slug,
        is_published: published,
        published_at: published ? (spec.publishedAt ?? new Date()) : null,
        ...spec.web,
      },
    });
    return { ...row, variants };
  }

  // ---------------------------------------------------------------- calls

  const signed = (host: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    return {
      'X-Store-Host': host,
      'X-Store-Timestamp': String(timestamp),
      'X-Store-Signature': signStoreHost(host, timestamp, secret),
    };
  };
  const get = (shop: { host: string }, path: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/public/store${path}`)
      .set('Host', 'localhost')
      .set(signed(shop.host));
  /** Every test visitor has its own address unless it says otherwise, so the per-visitor limit is not shared */
  const post = (shop: { host: string }, body: unknown, address?: string) => {
    visitor += 1;
    return request(app.getHttpServer())
      .post('/api/v1/public/store/quote')
      .set('Host', 'localhost')
      .set(signed(shop.host))
      .set(
        'X-Forwarded-For',
        address ?? `198.18.${Math.floor(visitor / 250)}.${visitor % 250}`,
      )
      .send(body as object);
  };

  const ROUTES = [
    '/categories',
    '/tags',
    '/products',
    '/products/anything',
    '/sitemap-data',
    '/slug-redirects/product/anything',
  ];

  /** Nothing in a public answer may carry a cost, a wholesale price, a product code, a batch number or a shop id */
  const expectNoSecrets = (body: unknown) => {
    const text = JSON.stringify(body);
    expect(text).not.toContain(String(COST));
    expect(text).not.toContain(String(WHOLESALE));
    expect(text).not.toContain('SECRETCODE');
    expect(text).not.toContain('BATCH');
    expect(text).not.toMatch(
      /cost|wholesale|consumer_id|cloudinary_public_id|barcode|batch|quantity/i,
    );
  };

  const slugs = (response: request.Response) =>
    (response.body.items as { slug: string }[]).map((item) => item.slug);

  // ---------------------------------------------------------------- the door

  it('[BE-SCAT-001] {StoreCatalogService.liveShop} (happy-path) the shop, its Online branch and few-left threshold come from the signed host alone', async () => {
    const shop = await liveShop();
    await store.updateSettings(shop.id, { few_left_threshold: 2 });
    expect(await catalog.liveShop(shop.host)).toEqual({
      consumerId: shop.id,
      branchId: shop.branchId,
      fewLeftThreshold: 2,
    });
  });

  it('[BE-SCAT-002] {StoreCatalogService.liveShop} (failure) a draft, suspended, unknown or deleted shop is the same 404 on every catalogue route and on quote', async () => {
    const draft = await liveShop();
    await store.unpublish(draft.id);
    const lost = await liveShop();
    await consumers.update(lost.id, { plan_id: (await planWith([])).id });
    await clearCache();
    const deleted = await liveShop();
    await db.consumer.update({
      where: { id: deleted.id },
      data: { deleted_at: new Date() },
    });

    for (const target of [draft, lost, deleted, { host: 'nobody.localhost' }]) {
      await expect(catalog.liveShop(target.host)).rejects.toMatchObject({
        status: 404,
      });
      for (const path of ROUTES) {
        const response = await get(target, path);
        expect({ path, status: response.status, body: response.body }).toEqual({
          path,
          status: 404,
          body: {
            statusCode: 404,
            message: 'Store not found.',
            error: 'Not Found',
          },
        });
        expect(response.headers['cache-control']).toBe('no-store');
      }
      const quote = await post(target, {
        items: [{ variant_id: 1, qty: 1 }],
      });
      expect(quote.status).toBe(404);
      expect(quote.body.message).toBe('Store not found.');
    }
  });

  it('[BE-SCAT-003] every catalogue route and quote refuses an unsigned or wrongly signed call with one 403', async () => {
    const shop = await liveShop();
    const expected = {
      statusCode: 403,
      message: 'Invalid store signature.',
      error: 'Forbidden',
    };
    for (const path of [...ROUTES, '/quote']) {
      const call = () =>
        path === '/quote'
          ? request(app.getHttpServer()).post(`/api/v1/public/store${path}`)
          : request(app.getHttpServer()).get(`/api/v1/public/store${path}`);
      for (const headers of [
        {},
        { ...signed(shop.host), 'X-Store-Host': 'other.localhost' },
        { ...signed(shop.host), 'X-Store-Signature': '0'.repeat(64) },
      ]) {
        const response = await call().set('Host', 'localhost').set(headers);
        expect({ path, body: response.body }).toEqual({
          path,
          body: expected,
        });
      }
    }
  });

  // ---------------------------------------------------------------- listing

  it('[BE-SCAT-010] {StoreCatalogService.list} (happy-path) (cross-tenant) lists only this shop’s published products with regular prices and Online-branch stock', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const mine = await category(shop, 'tops');
    const theirs = await category(other, 'tops');
    const picture = await media(shop, 'stores/secret-id/tee');
    const tee = await product(shop, {
      slug: 'tee',
      name: 'Classic Tee',
      categoryId: mine.id,
      variants: [
        { price: 500, stock: 3 },
        { price: 650, stock: 0 },
      ],
    });
    await db.productWebImage.create({
      data: {
        consumer_id: shop.id,
        product_id: tee.id,
        media_id: picture.id,
        position: 0,
      },
    });
    await product(shop, {
      slug: 'draft',
      categoryId: mine.id,
      published: false,
    });
    await product(shop, {
      slug: 'no-variant',
      categoryId: mine.id,
      variants: [],
    });
    await product(other, { slug: 'theirs', categoryId: theirs.id });

    const response = await get(shop, '/products');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe(
      'public, max-age=30, stale-while-revalidate=120',
    );
    expect(response.headers.vary).toContain('x-store-host');
    expect(response.body).toEqual({
      items: [
        {
          id: tee.id,
          slug: 'tee',
          name: 'Classic Tee',
          category: { slug: 'tops', name: 'Category tops' },
          price_from: '500.00',
          price_to: '650.00',
          image: {
            id: picture.id,
            alt: 'Alt',
            width: 800,
            height: 800,
            url: expect.stringContaining('w_1200/stores/secret-id/tee'),
            url_template: expect.stringContaining('w_{w}'),
          },
          stock: {
            status: 'FEW_LEFT',
            label: 'Only 3 left',
            left: 3,
            max_per_order: 3,
          },
          has_variants: true,
        },
      ],
      next_cursor: null,
    });
    expectNoSecrets(response.body);
    expect(slugs(await get(other, '/products'))).toEqual(['theirs']);
  });

  it('[BE-SCAT-011] stock is the Online branch only, less what is reserved, without expired batches', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const item = await product(shop, {
      slug: 'item',
      categoryId: tops.id,
      variants: [{ stock: 0 }],
    });
    const variantId = item.variants[0].id;
    // plenty at the counter, which the web never sells
    await createBatch(db, shop.tenant, {
      variant_id: variantId,
      quantity: 50,
    });
    await createBatch(db, shop.tenant, {
      variant_id: variantId,
      branch_id: shop.branchId,
      quantity: 40,
      expiry_date: new Date(Date.now() - 3 * DAY),
    });
    const stock = async () =>
      (await get(shop, '/products/item')).body.variants[0].stock;
    expect(await stock()).toMatchObject({
      status: 'OUT_OF_STOCK',
      max_per_order: 0,
    });

    const batch = await createBatch(db, shop.tenant, {
      variant_id: variantId,
      branch_id: shop.branchId,
      quantity: 8,
    });
    expect(await stock()).toEqual({
      status: 'IN_STOCK',
      label: 'In stock',
      left: null,
      max_per_order: 8,
    });
    await db.inventoryBatch.update({
      where: { id: batch.id },
      data: { reserved_quantity: 6 },
    });
    expect(await stock()).toMatchObject({ status: 'FEW_LEFT', left: 2 });
    await db.inventoryBatch.update({
      where: { id: batch.id },
      data: { reserved_quantity: 0 },
    });
  });

  it('[BE-SCAT-012] filters by visible category and tag, and searches names, SKUs and visible tag names literally', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const hidden = await category(shop, 'clearance', { visible: false });
    const summer = await tag(shop, 'summer', 'Summer Wear');
    const internal = await tag(shop, 'internal', 'Deadstock', false);
    await product(shop, {
      slug: 'shirt',
      name: 'Linen Shirt',
      categoryId: tops.id,
      tags: [summer.id, internal.id],
      variants: [{ sku: 'LIN-001' }],
    });
    await product(shop, {
      slug: 'mug',
      name: '100% Cotton Mug',
      categoryId: hidden.id,
    });

    const list = async (query: string) =>
      slugs(await get(shop, `/products?${query}`)).sort();
    expect(await list('category=tops')).toEqual(['shirt']);
    expect(await list('tag=summer')).toEqual(['shirt']);
    expect(await list('category=clearance')).toEqual([]);
    expect(await list('category=nope')).toEqual([]);
    expect(await list('tag=internal')).toEqual([]);
    expect(await list('q=linen')).toEqual(['shirt']);
    expect(await list('q=lin-00')).toEqual(['shirt']);
    expect(await list('q=summer%20wear')).toEqual(['shirt']);
    // a hidden tag and the internal product code find nothing; % and _ are letters
    expect(await list('q=deadstock')).toEqual([]);
    expect(await list('q=SECRETCODE')).toEqual([]);
    expect(await list('q=100%25')).toEqual(['mug']);
    expect(await list('q=%25%25')).toEqual([]);
    expect(await list('q=__')).toEqual([]);
    expect(await list(`q=${encodeURIComponent("' OR 1=1 --")}`)).toEqual([]);
    // a product in a hidden category is still sold, without the category
    const mug = (await get(shop, '/products/mug')).body;
    expect(mug.category).toBeNull();
    const shirt = (await get(shop, '/products/shirt')).body;
    expect(shirt.tags).toEqual([{ slug: 'summer', name: 'Summer Wear' }]);
  });

  it('[BE-SCAT-013] pages through every product once in each sort order, ties broken by id', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const at = new Date('2026-03-01T10:00:00.000Z');
    const later = new Date('2026-03-02T10:00:00.000Z');
    const prices = [300, 100, 200, 200, 100];
    for (const [index, price] of prices.entries()) {
      await product(shop, {
        slug: `p${index}`,
        categoryId: tops.id,
        publishedAt: index === 0 ? later : at,
        variants: [{ price }, { price: price + 900 }],
      });
    }
    // newer and cheaper than everything, and none of them for sale: they must not take a place on a page
    for (const slug of ['draft-1', 'draft-2']) {
      await product(shop, {
        slug,
        categoryId: tops.id,
        published: false,
        variants: [{ price: 1 }],
      });
    }
    await db.productWeb.updateMany({
      where: { consumer_id: shop.id, slug: { startsWith: 'draft' } },
      data: { published_at: new Date('2026-04-01T00:00:00.000Z') },
    });
    const walk = async (sort: string) => {
      const seen: string[] = [];
      const sizes: number[] = [];
      let cursor = '';
      for (let page = 0; page < 10; page++) {
        const response = await get(
          shop,
          `/products?sort=${sort}&limit=2${cursor}`,
        );
        expect(response.status).toBe(200);
        seen.push(...slugs(response));
        sizes.push(slugs(response).length);
        if (!response.body.next_cursor) {
          expect(sizes).toEqual([2, 2, 1]);
          return seen;
        }
        cursor = `&cursor=${response.body.next_cursor}`;
      }
      throw new Error('the cursor never ended');
    };
    expect(await walk('newest')).toEqual(['p0', 'p4', 'p3', 'p2', 'p1']);
    expect(await walk('price_asc')).toEqual(['p1', 'p4', 'p2', 'p3', 'p0']);
    expect(await walk('price_desc')).toEqual(['p0', 'p3', 'p2', 'p4', 'p1']);
    const first = await get(shop, '/products?limit=2');
    const mismatch = await get(
      shop,
      `/products?sort=price_asc&cursor=${first.body.next_cursor}`,
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.message).toBe('That page link is not valid.');
  });

  it('[BE-SCAT-014] {StoreCatalogService.list} (failure) bad query values are readable 400s, never server errors', async () => {
    const shop = await liveShop();
    const cases: Array<[string, string]> = [
      ['sort=cheapest', 'Sort by newest, price_asc or price_desc.'],
      ['limit=0', 'A page holds 1 to 48 products.'],
      ['limit=49', 'A page holds 1 to 48 products.'],
      ['limit=abc', 'A page holds 1 to 48 products.'],
      ['q=a', 'Search text must be 2 to 80 characters.'],
      ['q=%20%20a%20', 'Search text must be 2 to 80 characters.'],
      [`q=${'a'.repeat(81)}`, 'Search text must be 2 to 80 characters.'],
      ['q=ab%00cd', 'Search text must be 2 to 80 characters.'],
      ['q=aa&q=bb', 'Search text must be 2 to 80 characters.'],
      ['category=a%00', 'That filter is not valid.'],
      ['tag=x&tag=y', 'That filter is not valid.'],
      ['cursor=garbage', 'That page link is not valid.'],
    ];
    for (const [query, message] of cases) {
      const response = await get(shop, `/products?${query}`);
      expect({ query, status: response.status, body: response.body }).toEqual({
        query,
        status: 400,
        body: expect.objectContaining({
          statusCode: 400,
          error: 'Bad Request',
          message,
        }),
      });
    }
    // anything the storefront does not use is ignored
    expect((await get(shop, '/products?utm_source=x')).status).toBe(200);
  });

  // ---------------------------------------------------------------- detail

  it('[BE-SCAT-020] {StoreCatalogService.detail} (happy-path) (cross-tenant) the product page shows web fields, pictures in order, variants and only published picks', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const tops = await category(shop, 'tops');
    const theirs = await category(other, 'tops');
    const pick = await product(shop, { slug: 'pick', categoryId: tops.id });
    const draftPick = await product(shop, {
      slug: 'draft-pick',
      categoryId: tops.id,
      published: false,
    });
    const foreign = await product(other, {
      slug: 'tee',
      categoryId: theirs.id,
      name: 'Their Tee',
    });
    const front = await media(shop, 'stores/a/front', 'Front');
    const back = await media(shop, 'stores/a/back', 'Back');
    const tee = await product(shop, {
      slug: 'tee',
      name: 'Classic Tee',
      categoryId: tops.id,
      description: 'Counter words',
      variants: [
        { name: 'M', price: 500, stock: 30, sku: 'TEE-M' },
        { name: 'L', price: 550, stock: 0, sku: 'TEE-L' },
      ],
      web: {
        web_description: 'Soft cotton.\nWashed.',
        size_chart_enabled: true,
        size_chart: { cols: ['Size'], rows: [['M']], hidden: 'x' },
        goes_well_with: [draftPick.id, pick.id],
      },
    });
    await db.productWebImage.createMany({
      data: [
        {
          consumer_id: shop.id,
          product_id: tee.id,
          media_id: back.id,
          position: 1,
          variant_id: tee.variants[1].id,
          alt: 'L from behind',
        },
        {
          consumer_id: shop.id,
          product_id: tee.id,
          media_id: front.id,
          position: 0,
        },
      ],
    });

    const response = await get(shop, '/products/tee');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: tee.id,
      name: 'Classic Tee',
      description: 'Soft cotton.\nWashed.',
      seo: { title: 'Classic Tee', description: 'Soft cotton.\nWashed.' },
      size_chart: { cols: ['Size'], rows: [['M']] },
      ask_for_size: false,
      price_from: '500.00',
      price_to: '550.00',
      stock: { status: 'IN_STOCK', max_per_order: 20 },
    });
    expect(response.body.size_chart).not.toHaveProperty('hidden');
    expect(
      response.body.images.map((image: { position: number; alt: string }) => [
        image.position,
        image.alt,
      ]),
    ).toEqual([
      [0, 'Front'],
      [1, 'L from behind'],
    ]);
    expect(response.body.variants).toEqual([
      {
        id: tee.variants[0].id,
        name: 'M',
        sku: 'TEE-M',
        price: '500.00',
        stock: {
          status: 'IN_STOCK',
          label: 'In stock',
          left: null,
          max_per_order: 20,
        },
        image: null,
      },
      {
        id: tee.variants[1].id,
        name: 'L',
        sku: 'TEE-L',
        price: '550.00',
        stock: {
          status: 'OUT_OF_STOCK',
          label: 'Out of stock',
          left: null,
          max_per_order: 0,
        },
        image: expect.objectContaining({ id: back.id, alt: 'L from behind' }),
      },
    ]);
    expect(
      response.body.goes_well_with.map((card: { slug: string }) => card.slug),
    ).toEqual(['pick']);
    expect(Date.parse(response.body.updated_at)).not.toBeNaN();
    expectNoSecrets(response.body);
    expect((await get(other, '/products/tee')).body.id).toBe(foreign.id);
  });

  it('[BE-SCAT-022] {StoreCatalogService.detail} (happy-path) (cross-tenant) with no hand-picked products the page suggests in-stock products of the same category, then of a shared tag, never other shops’ or its own', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const tops = await category(shop, 'tops');
    const shoes = await category(shop, 'shoes');
    const theirs = await category(other, 'tops');
    const sale = await tag(shop, 'sale', 'Sale');
    const tee = await product(shop, {
      slug: 'tee',
      categoryId: tops.id,
      tags: [sale.id],
    });
    await product(shop, { slug: 'same-cat', categoryId: tops.id });
    await product(shop, {
      slug: 'same-tag',
      categoryId: shoes.id,
      tags: [sale.id],
    });
    await product(shop, { slug: 'unrelated', categoryId: shoes.id });
    await product(shop, {
      slug: 'sold-out',
      categoryId: tops.id,
      variants: [{ stock: 0 }],
    });
    await product(shop, {
      slug: 'draft',
      categoryId: tops.id,
      published: false,
    });
    await product(other, { slug: 'their-top', categoryId: theirs.id });

    const body = (await get(shop, '/products/tee')).body;
    expect(
      body.goes_well_with.map((card: { slug: string }) => card.slug),
    ).toEqual(['same-cat', 'same-tag']);
    expect(body.goes_well_with_source).toBe('auto');
    expect(
      body.goes_well_with.map((card: { id: number }) => card.id),
    ).not.toContain(tee.id);
  });

  it('[BE-SCAT-023] {StoreCatalogService.detail} (happy-path) hand-picked products come first and the rest of the row is filled without repeating them', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const pick = await product(shop, { slug: 'pick', categoryId: tops.id });
    await product(shop, { slug: 'other-top', categoryId: tops.id });
    await product(shop, {
      slug: 'tee',
      categoryId: tops.id,
      web: { goes_well_with: [pick.id] },
    });

    const body = (await get(shop, '/products/tee')).body;
    expect(
      body.goes_well_with.map((card: { slug: string }) => card.slug),
    ).toEqual(['pick', 'other-top']);
    expect(body.goes_well_with_source).toBe('manual');
  });

  it('[BE-SCAT-024] {StoreCatalogService.detail} (edge) a product alone in its category with no tags gets no suggestions', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const shoes = await category(shop, 'shoes');
    await product(shop, { slug: 'other-shoe', categoryId: shoes.id });
    await product(shop, { slug: 'lone', categoryId: tops.id });

    const body = (await get(shop, '/products/lone')).body;
    expect(body.goes_well_with).toEqual([]);
    expect(body.goes_well_with_source).toBe('auto');
  });

  it('[BE-SCAT-021] {StoreCatalogService.detail} (failure) (cross-tenant) unknown, unpublished, variantless and other shops’ slugs are one 404', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const tops = await category(shop, 'tops');
    const theirs = await category(other, 'tops');
    await product(shop, {
      slug: 'draft',
      categoryId: tops.id,
      published: false,
    });
    await product(shop, { slug: 'empty', categoryId: tops.id, variants: [] });
    await product(other, { slug: 'only-theirs', categoryId: theirs.id });
    for (const slug of [
      'nothing',
      'draft',
      'empty',
      'only-theirs',
      'a%00b',
      'x'.repeat(300),
    ]) {
      const response = await get(shop, `/products/${slug}`);
      expect({ slug, body: response.body }).toEqual({
        slug,
        body: {
          statusCode: 404,
          message: 'Product not found.',
          error: 'Not Found',
        },
      });
    }
  });

  // ------------------------------------------------- categories, tags, sitemap

  it('[BE-SCAT-030] {StoreCatalogService.categories} {StoreCatalogService.tags} (happy-path) (cross-tenant) visible collections with published products, counted and ordered', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const zed = await category(shop, 'zed', { name: 'Zed', position: 0 });
    const alpha = await category(shop, 'alpha', {
      name: 'Alpha',
      position: 0,
    });
    const last = await category(shop, 'first-by-name', {
      name: 'Aaa',
      position: 5,
    });
    const hidden = await category(shop, 'hidden', { visible: false });
    const empty = await category(shop, 'empty');
    const sale = await tag(shop, 'sale', 'Sale');
    const secretTag = await tag(shop, 'secret', 'Secret', false);
    const unused = await tag(shop, 'unused', 'Unused');
    const cover = await media(shop, 'stores/a/cover', 'Cover');
    await db.categoryWeb.update({
      where: { category_id: alpha.id },
      data: { cover_media_id: cover.id },
    });
    await product(shop, {
      slug: 'a',
      categoryId: zed.id,
      tags: [sale.id, secretTag.id],
    });
    await product(shop, { slug: 'b', categoryId: zed.id });
    await product(shop, {
      slug: 'c',
      categoryId: zed.id,
      published: false,
      tags: [unused.id],
    });
    await product(shop, { slug: 'v', categoryId: zed.id, variants: [] });
    await product(shop, { slug: 'd', categoryId: alpha.id });
    await product(shop, { slug: 'e', categoryId: last.id });
    await product(shop, { slug: 'f', categoryId: hidden.id });
    await product(shop, {
      slug: 'g',
      categoryId: empty.id,
      published: false,
    });
    const theirs = await category(other, 'zed');
    await product(other, { slug: 'x', categoryId: theirs.id });

    const categories = (await get(shop, '/categories')).body;
    expect(categories).toEqual([
      {
        id: alpha.id,
        slug: 'alpha',
        name: 'Alpha',
        cover: expect.objectContaining({ id: cover.id }),
        product_count: 1,
        position: 0,
      },
      {
        id: zed.id,
        slug: 'zed',
        name: 'Zed',
        cover: null,
        product_count: 2,
        position: 0,
      },
      {
        id: last.id,
        slug: 'first-by-name',
        name: 'Aaa',
        cover: null,
        product_count: 1,
        position: 5,
      },
    ]);
    const tags = await get(shop, '/tags');
    expect(tags.body).toEqual([
      {
        id: sale.id,
        slug: 'sale',
        name: 'Sale',
        cover: null,
        product_count: 1,
        position: 0,
      },
    ]);
    expectNoSecrets([categories, tags.body]);
    expect((await get(other, '/tags')).body).toEqual([]);
  });

  it('[BE-SCAT-031] {StoreCatalogService.categories} {StoreCatalogService.tags} {StoreCatalogService.sitemap} (failure) a host with no store has none of them', async () => {
    for (const call of [
      () => catalog.categories('nobody.localhost'),
      () => catalog.tags('nobody.localhost'),
      () => catalog.sitemap('nobody.localhost'),
    ]) {
      await expect(call()).rejects.toMatchObject({
        message: 'Store not found.',
      });
    }
  });

  it('[BE-SCAT-032] {StoreCatalogService.sitemap} (happy-path) (cross-tenant) lists published products newest first and visible collections that have any', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const tops = await category(shop, 'tops');
    await category(shop, 'empty');
    const sale = await tag(shop, 'sale', 'Sale');
    await product(shop, {
      slug: 'old',
      categoryId: tops.id,
      publishedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await product(shop, {
      slug: 'new',
      categoryId: tops.id,
      publishedAt: new Date('2026-02-01T00:00:00Z'),
      tags: [sale.id],
    });
    await product(shop, {
      slug: 'draft',
      categoryId: tops.id,
      published: false,
    });
    await product(other, {
      slug: 'theirs',
      categoryId: (await category(other, 'theirs')).id,
    });
    const response = await get(shop, '/sitemap-data');
    const at = expect.any(String);
    expect(response.body).toEqual({
      products: [
        { slug: 'new', updated_at: at },
        { slug: 'old', updated_at: at },
      ],
      categories: [{ slug: 'tops', updated_at: at }],
      tags: [{ slug: 'sale', updated_at: at }],
    });
  });

  // ---------------------------------------------------------------- redirects

  it('[BE-SCAT-040] {StoreCatalogService.redirect} (happy-path) (cross-tenant) an old address of something the visitor may see answers the new one', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    await tag(shop, 'sale', 'Sale');
    await product(shop, { slug: 'new-tee', categoryId: tops.id });
    await db.slugRedirect.createMany({
      data: [
        {
          consumer_id: shop.id,
          entity: 'PRODUCT',
          from_slug: 'old-tee',
          to_slug: 'new-tee',
        },
        {
          consumer_id: shop.id,
          entity: 'CATEGORY',
          from_slug: 'shirts',
          to_slug: 'tops',
        },
        {
          consumer_id: shop.id,
          entity: 'TAG',
          from_slug: 'deals',
          to_slug: 'sale',
        },
      ],
    });
    const to = async (path: string) =>
      (await get(shop, `/slug-redirects/${path}`)).body;
    expect(await to('product/old-tee')).toEqual({ to_slug: 'new-tee' });
    expect(await to('category/shirts')).toEqual({ to_slug: 'tops' });
    expect(await to('tag/deals')).toEqual({ to_slug: 'sale' });
    const other = await liveShop();
    expect((await get(other, '/slug-redirects/product/old-tee')).status).toBe(
      404,
    );
  });

  it('[BE-SCAT-041] {StoreCatalogService.redirect} (failure) no redirect for an unknown slug, a bad entity or a target the visitor may not see', async () => {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    await category(shop, 'gone', { visible: false });
    await tag(shop, 'off', 'Off', false);
    await product(shop, {
      slug: 'draft',
      categoryId: tops.id,
      published: false,
    });
    await db.slugRedirect.createMany({
      data: (
        [
          ['PRODUCT', 'to-draft', 'draft'],
          ['CATEGORY', 'to-hidden', 'gone'],
          ['TAG', 'to-hidden', 'off'],
        ] as const
      ).map(([entity, from_slug, to_slug]) => ({
        consumer_id: shop.id,
        entity,
        from_slug,
        to_slug,
      })),
    });
    for (const path of [
      'product/to-draft',
      'category/to-hidden',
      'tag/to-hidden',
      'product/unknown',
      'constructor/unknown',
      '__proto__/unknown',
      'PRODUCT/to-draft',
      'product/a%00b',
    ]) {
      const response = await get(shop, `/slug-redirects/${path}`);
      expect({ path, status: response.status, body: response.body }).toEqual({
        path,
        status: 404,
        body: { statusCode: 404, message: 'No redirect.', error: 'Not Found' },
      });
    }
  });

  // ---------------------------------------------------------------- quote

  async function cartShop() {
    const shop = await liveShop();
    const tops = await category(shop, 'tops');
    const tee = await product(shop, {
      slug: 'tee',
      name: 'Classic Tee',
      categoryId: tops.id,
      variants: [{ name: 'M', price: 500, stock: 10 }],
    });
    const cap = await product(shop, {
      slug: 'cap',
      name: 'Cap',
      categoryId: tops.id,
      tax: 5,
      variants: [{ name: 'Cap', price: 200, stock: 2 }],
    });
    return {
      shop,
      tee: tee.variants[0].id,
      cap: cap.variants[0].id,
      categoryId: tops.id,
    };
  }

  const promotion = (
    shop: Shop,
    overrides: Record<string, unknown>,
    variants: number[],
    branches?: number[],
  ) =>
    createPromotion(db, shop.tenant, {
      variants,
      branches,
      overrides: { auto_apply: true, scope: 'SINGLE_PRODUCT', ...overrides },
    });

  it('[BE-SQUO-001] {StoreQuoteService.quote} {StoreQuoteService.price} (happy-path) prices the cart from the catalogue, merges repeats and adds delivery', async () => {
    const { shop, tee, cap } = await cartShop();
    await store.updateSettings(shop.id, {
      inside_dhaka: 70,
      outside_dhaka: 140,
      free_over: 5000,
    });
    const response = await post(shop, {
      items: [
        { variant_id: tee, qty: 1 },
        { variant_id: cap, qty: 2 },
        { variant_id: tee, qty: 2 },
      ],
      area: 'OUTSIDE_DHAKA',
    });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      lines: [
        {
          variant_id: tee,
          product_slug: 'tee',
          product_name: 'Classic Tee',
          variant_name: 'M',
          image: null,
          unit_price: '500.00',
          qty: 3,
          line_total: '1500.00',
          available: true,
          max_qty: 10,
        },
        {
          variant_id: cap,
          product_slug: 'cap',
          product_name: 'Cap',
          variant_name: 'Cap',
          image: null,
          unit_price: '200.00',
          qty: 2,
          line_total: '420.00',
          available: true,
          max_qty: 2,
        },
      ],
      subtotal: '1920.00',
      discount: '0.00',
      discount_label: null,
      promo_code: null,
      delivery: '140.00',
      delivery_free: false,
      total: '2060.00',
      currency: 'BDT',
      can_order: true,
      messages: [
        { kind: 'info', text: 'Item totals include ৳20 tax.' },
        { kind: 'info', text: 'Spend ৳3,080 more for free delivery.' },
      ],
    });
    expectNoSecrets(response.body);
  });

  it('[BE-SQUO-002] {StoreQuoteService.price} (failure) (cross-tenant) another shop’s, an unpublished or an unknown variant cannot be priced', async () => {
    const { shop, tee, categoryId } = await cartShop();
    const other = await cartShop();
    const draft = await product(shop, {
      slug: 'draft',
      categoryId,
      published: false,
    });
    for (const variant_id of [other.tee, draft.variants[0].id, 999999]) {
      const response = await post(shop, {
        items: [
          { variant_id: tee, qty: 1 },
          { variant_id, qty: 1 },
        ],
      });
      expect(response.body).toEqual({
        statusCode: 400,
        message: 'One of the items is no longer available.',
        error: 'Bad Request',
      });
    }
    await expect(
      quotes.price(await catalog.liveShop(shop.host), {
        items: [{ variant_id: other.tee, qty: 1 }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      quotes.quote('nobody.localhost', {
        items: [{ variant_id: tee, qty: 1 }],
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('[BE-SQUO-003] a line beyond the sellable stock is answered, not refused, and blocks ordering', async () => {
    const { shop, cap } = await cartShop();
    const response = await post(shop, {
      items: [{ variant_id: cap, qty: 3 }],
    });
    expect(response.status).toBe(200);
    expect(response.body.can_order).toBe(false);
    expect(response.body.lines[0]).toMatchObject({
      available: false,
      max_qty: 2,
    });
    expect(response.body.messages[0]).toEqual({
      kind: 'error',
      text: 'Only 2 left of Cap.',
      variant_id: cap,
    });
  });

  it('[BE-SQUO-004] {StoreQuoteService.quote} (failure) a price sent by the browser and malformed carts are readable 400s', async () => {
    const { shop, tee } = await cartShop();
    const item = { variant_id: tee, qty: 1 };
    const bodies: unknown[] = [
      { items: [{ ...item, unit_price: 1 }] },
      { items: [item], total: '1.00' },
      { items: [item], discount: 500 },
      {},
      { items: [] },
      { items: 'nope' },
      { items: [null] },
      { items: [5] },
      { items: [[item]] },
      { items: [{ variant_id: tee }] },
      { items: [{ variant_id: tee, qty: 0 }] },
      { items: [{ variant_id: tee, qty: 100 }] },
      { items: [{ variant_id: tee, qty: 1.5 }] },
      { items: [{ variant_id: tee, qty: '1' }] },
      { items: [{ variant_id: -1, qty: 1 }] },
      { items: [{ variant_id: 99999999999, qty: 1 }] },
      { items: Array.from({ length: 31 }, () => item) },
      { items: [item], area: 'MARS' },
      { items: [item], phone: 17 },
      { items: [item], promo_code: 'x'.repeat(41) },
      [],
      [item],
    ];
    for (const body of bodies) {
      const response = await post(shop, body);
      expect({ body, status: response.status }).toEqual({
        body,
        status: 400,
      });
      expect(response.body).toEqual(
        expect.objectContaining({
          statusCode: 400,
          error: 'Bad Request',
          // one sentence: capital first, a single full stop at the end
          message: expect.stringMatching(/^[A-Z].{3,}[^.]\.$/),
        }),
      );
      expect(response.headers['cache-control']).toBe('no-store');
    }
    const price = await post(shop, { items: [{ ...item, unit_price: 1 }] });
    expect(price.body.message).toBe(
      'Item 1: property unit_price should not exist.',
    );
  });

  it('[BE-SQUO-010] the best automatic promotion of the Online branch applies once; others are ignored', async () => {
    const { shop, tee, cap } = await cartShop();
    await promotion(shop, { name: 'Small', discount_value: 5 }, [tee]);
    await promotion(shop, { name: 'Eid offer', discount_value: 10 }, [tee]);
    await promotion(
      shop,
      { name: 'Counter only', discount_value: 50, auto_apply: false },
      [tee],
    );
    await promotion(
      shop,
      { name: 'Other branch', discount_value: 60, branch_specific: true },
      [tee],
      [shop.tenant.branches[0].id],
    );
    await promotion(
      shop,
      {
        name: 'Over',
        discount_value: 70,
        end_date: new Date('2021-01-01T00:00:00Z'),
      },
      [tee],
    );
    await promotion(shop, { name: 'Cap deal', discount_value: 1 }, [cap]);
    const response = await post(shop, {
      items: [{ variant_id: tee, qty: 2 }],
      promo_code: 'EID10',
    });
    expect(response.body).toMatchObject({
      subtotal: '1000.00',
      discount: '100.00',
      discount_label: 'Eid offer',
      total: '980.00',
    });
    expect(response.body.messages).toEqual([
      { kind: 'info', text: 'Eid offer: you save ৳100.' },
      { kind: 'warning', text: 'That promo code is not valid.' },
    ]);
  });

  it('[BE-SQUO-013] {StoreQuoteService.quote} (happy-path) a typed promo code is priced and named; a bigger automatic offer wins over a smaller code; a wrong code is only a warning', async () => {
    const { shop, tee } = await cartShop();
    const plan = await db.consumer.findUniqueOrThrow({
      where: { id: shop.id },
      select: { plan_id: true },
    });
    await db.planFeature.create({
      data: { plan_id: plan.plan_id, feature_key: 'campaigns' },
    });
    await clearCache();
    const coded = await promotion(
      shop,
      { name: 'Code offer', discount_value: 10, auto_apply: false },
      [tee],
    );
    await db.promoCode.create({
      data: {
        consumer_id: shop.id,
        promotion_id: coded.id,
        code: 'SAVE10',
      },
    });
    const items = [{ variant_id: tee, qty: 2 }];

    const applied = await post(shop, { items, promo_code: ' save10 ' });
    expect(applied.body).toMatchObject({
      discount: '100.00',
      discount_label: 'Code offer',
      promo_code: 'SAVE10',
      total: expect.any(String),
    });
    expect(applied.body.messages).toContainEqual({
      kind: 'info',
      text: 'Code SAVE10 applied (Code offer): you save ৳100.',
    });

    const wrong = await post(shop, { items, promo_code: 'NOPE' });
    expect(wrong.body).toMatchObject({ discount: '0.00', promo_code: null });
    expect(wrong.body.messages).toContainEqual({
      kind: 'warning',
      text: 'That promo code is not valid.',
    });

    await promotion(shop, { name: 'Big offer', discount_value: 30 }, [tee]);
    const beaten = await post(shop, { items, promo_code: 'SAVE10' });
    expect(beaten.body).toMatchObject({
      discount: '300.00',
      discount_label: 'Big offer',
      promo_code: null,
    });
    expect(beaten.body.messages).toContainEqual({
      kind: 'warning',
      text: 'Big offer already gives you a bigger saving than that code.',
    });
    expect(
      await db.promoCode.findFirstOrThrow({ where: { code: 'SAVE10' } }),
    ).toMatchObject({ redeemed_count: 0 });
  });

  it('[BE-SQUO-011] a minimum purchase is advertised only when spending the rest would really unlock the offer', async () => {
    const { shop, tee, cap } = await cartShop();
    await promotion(
      shop,
      { name: 'Big basket', discount_value: 10, min_purchase: 800 },
      [tee],
    );
    // needs the cap, which this cart does not have: never advertised, although its gap is smaller
    await promotion(
      shop,
      { name: 'Cap basket', discount_value: 10, min_purchase: 600 },
      [cap],
    );
    const response = await post(shop, {
      items: [{ variant_id: tee, qty: 1 }],
    });
    expect(response.body.discount).toBe('0.00');
    expect(response.body.messages).toEqual([
      { kind: 'info', text: 'Spend ৳300 more to get Big basket.' },
    ]);
    const enough = await post(shop, { items: [{ variant_id: tee, qty: 2 }] });
    expect(enough.body).toMatchObject({
      discount: '100.00',
      discount_label: 'Big basket',
    });
  });

  it('[BE-SQUO-012] (cross-tenant) a member offer needs the phone of this shop’s own customer, however it is typed', async () => {
    const { shop, tee } = await cartShop();
    const other = await cartShop();
    await promotion(
      shop,
      { name: 'Members', discount_value: 10, member_only: true },
      [tee],
    );
    await createCustomer(db, { consumer_id: shop.id, phone: '01712345678' });
    await createCustomer(db, {
      consumer_id: other.shop.id,
      phone: '01812345678',
    });
    const discount = async (phone?: string) =>
      (await post(shop, { items: [{ variant_id: tee, qty: 1 }], phone })).body
        .discount;
    expect(await discount('01712345678')).toBe('50.00');
    expect(await discount('+8801712345678')).toBe('50.00');
    expect(await discount('880 1712-345678')).toBe('50.00');
    expect(await discount()).toBe('0.00');
    expect(await discount('01812345678')).toBe('0.00');
    expect(await discount('not a phone')).toBe('0.00');
  });

  it('[BE-SQUO-020] the 31st quote of one visitor in a minute is a 429 with Retry-After; another visitor is served', async () => {
    const { shop, tee } = await cartShop();
    const cart = { items: [{ variant_id: tee, qty: 1 }] };
    for (let i = 0; i < 30; i++) {
      expect((await post(shop, cart, '203.0.113.50')).status).toBe(200);
    }
    const refused = await post(shop, cart, '203.0.113.50');
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({
      statusCode: 429,
      message: 'Too many requests. Please wait a moment and try again.',
      error: 'Too Many Requests',
    });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect((await post(shop, cart, '203.0.113.51')).status).toBe(200);
  });

  // ------------------------------------------------------------ resolve media

  it('[BE-SCAT-050] {StorePublicService.site} (happy-path) (cross-tenant) resolve maps the pictures the published site names, only the shop’s own', async () => {
    const shop = await liveShop();
    const other = await liveShop();
    const logo = await media(shop, 'stores/a/logo', 'Logo');
    const hero = await media(shop, 'stores/a/hero', 'Hero');
    const foreign = await media(other, 'stores/b/private', 'Private');
    const draft = await db.storefrontVersion.findFirstOrThrow({
      where: { consumer_id: shop.id, status: 'DRAFT' },
    });
    const data = draft.data as { site: Record<string, unknown> };
    await db.storefrontVersion.update({
      where: { id: draft.id },
      data: {
        data: {
          ...data,
          site: { ...data.site, logo_media_id: logo.id },
          home: {
            sections: [
              {
                id: 'h',
                type: 'hero',
                enabled: true,
                settings: { media_id: hero.id },
              },
              {
                id: 'b',
                type: 'banner',
                enabled: true,
                settings: { media_id: foreign.id },
              },
            ],
          },
        },
      },
    });
    await store.publish(shop.id);
    const response = await get(shop, `/resolve?host=${shop.host}`);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=15');
    expect(response.headers.vary).toContain('x-store-host');
    expect(Object.keys(response.body.published_version.media).sort()).toEqual(
      [String(logo.id), String(hero.id)].sort(),
    );
    expect(response.body.published_version.media[logo.id]).toMatchObject({
      id: logo.id,
      alt: 'Logo',
    });
    expect(JSON.stringify(response.body)).not.toContain('stores/b/private');
    const config = await get(shop, '/config');
    expect(config.headers['cache-control']).toBe('public, max-age=15');
  });

  it('[BE-SCAT-051] {StorePublicService.site} (failure) no published version means no media, and an unknown host is a 404', async () => {
    const shop = await liveShop();
    await store.unpublish(shop.id);
    expect((await publicStore.site(shop.host)).published_version).toBeNull();
    await expect(publicStore.site('nobody.localhost')).rejects.toMatchObject({
      status: 404,
    });
  });
});
