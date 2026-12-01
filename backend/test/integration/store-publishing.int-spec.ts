import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { GroupPermission } from '../../src/common/features/permission-catalog';
import { CategoryService } from '../../src/consumer/category/services/category.service';
import { ProductService } from '../../src/consumer/product/services/product.service';
import { ConfigService } from '../../src/config/config.service';
import { StoreCatalogService } from '../../src/store/store-catalog.service';
import { StoreCollectionsService } from '../../src/store/store-collections.service';
import { signStoreHost } from '../../src/store/store-host';
import { StoreMediaService } from '../../src/store/store-media.service';
import {
  PRICE_NEEDS_PUBLISH,
  SLUG_TAKEN,
  StoreProductsService,
} from '../../src/store/store-products.service';
import { StoreQuoteService } from '../../src/store/store-quote.service';
import { StoreService } from '../../src/store/store.service';
import {
  createBatch,
  createCategory,
  createTenant,
  createVariant,
  seedPermissionCatalog,
  Tenant,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const COST = 41.37;
const WHOLESALE = 73.19;
const EDITOR = [
  GroupPermission.onlineStoreView,
  GroupPermission.onlineStoreProductsEdit,
];

describe('online store product publishing (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
  let store: StoreService;
  let products: StoreProductsService;
  let collections: StoreCollectionsService;
  let media: StoreMediaService;
  let catalog: StoreCatalogService;
  let quotes: StoreQuoteService;
  let categories: CategoryService;
  let posProducts: ProductService;
  let secret: string;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    consumers = get(ConsumerService);
    store = get(StoreService);
    products = get(StoreProductsService);
    collections = get(StoreCollectionsService);
    media = get(StoreMediaService);
    catalog = get(StoreCatalogService);
    quotes = get(StoreQuoteService);
    categories = get(CategoryService);
    posProducts = get(ProductService);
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

  /** Every permission there is, so the roles the tests make stay within the plan (INV-23) */
  const everyPermission = async () => ({
    create: (await db.permission.findMany({ select: { id: true } })).map(
      (permission) => ({ permission_id: permission.id }),
    ),
  });

  /** A shop whose plan has the Online Store (optionally capped), with a LIVE site */
  async function shop(opts: { limit?: number } = {}) {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    n += 1;
    const plan = await db.plan.create({
      data: {
        name: `Publishing plan ${n}`,
        price: 10,
        permissions: await everyPermission(),
        features: {
          create: [
            { feature_key: 'online_store' },
            ...(opts.limit === undefined
              ? []
              : [
                  {
                    feature_key: 'online_store.products',
                    limit_value: opts.limit,
                  },
                ]),
          ],
        },
      },
    });
    await consumers.update(id, { plan_id: plan.id });
    await clearCache();
    await store.publish(id);
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: id, is_online: true },
    });
    const category = await createCategory(db, {
      consumer_id: id,
      name: 'Summer Wear',
    });
    return {
      tenant,
      id,
      branchId: online.id,
      category,
      host: `${tenant.consumer.subdomain}.localhost`,
    };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  async function product(
    s: Shop,
    opts: {
      name?: string;
      price?: number;
      categoryId?: number | null;
      tags?: string[];
    } = {},
  ) {
    n += 1;
    const row = await db.product.create({
      data: {
        consumer_id: s.id,
        name: opts.name ?? `Linen Shirt ${n}`,
        code: `SECRETCODE${n}`,
        category_id:
          opts.categoryId === undefined ? s.category.id : opts.categoryId,
        tags: {
          create: await Promise.all(
            (opts.tags ?? []).map(async (name) => ({
              tag_id: (
                await db.tag.create({ data: { consumer_id: s.id, name } })
              ).id,
            })),
          ),
        },
      },
    });
    const variant = await createVariant(db, s.tenant, {
      product_id: row.id,
      name: 'M',
      regular_price: opts.price ?? 500,
      wholesale_price: WHOLESALE,
    });
    await createBatch(db, s.tenant, {
      variant_id: variant.id,
      branch_id: s.branchId,
      quantity: 8,
      cost_price: COST,
    });
    return { ...row, variant };
  }

  const picture = (s: Shop, name = 'pic') =>
    media.register(
      s.id,
      {
        public_id: `consumers/${s.id}/store/${name}${(n += 1)}`,
        format: 'jpg',
        bytes: 1000,
        width: 800,
        height: 800,
        kind: 'PRODUCT',
      },
      { permissions: [GroupPermission.onlineStoreProductsEdit] },
    );

  const publisher = { canPublish: true };

  const publicGet = (s: Shop, path: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    return request(app.getHttpServer())
      .get(`/api/v1/public/store${path}`)
      .set('Host', 'localhost')
      .set({
        'X-Store-Host': s.host,
        'X-Store-Timestamp': String(timestamp),
        'X-Store-Signature': signStoreHost(s.host, timestamp, secret),
      });
  };
  const publicSlugs = async (s: Shop) =>
    (await catalog.list(s.host, {})).items.map((item) => item.slug);

  // ---------------------------------------------------------------- publish

  it('[BE-SPUB-010] {StoreProductsService.publish} (happy-path) a published product shows on the website under a slug made from its name, with its category; unpublishing takes it away and keeps the address', async () => {
    const s = await shop();
    const item = await product(s, { name: 'Linen Shirt (Blue)' });
    expect(await publicSlugs(s)).toEqual([]);

    expect(await products.publish(s.id, [item.id])).toEqual({ published: 1 });
    expect(await publicSlugs(s)).toEqual(['linen-shirt-blue']);
    expect(await catalog.categories(s.host)).toEqual([
      expect.objectContaining({ slug: 'summer-wear', product_count: 1 }),
    ]);
    const first = await db.productWeb.findUniqueOrThrow({
      where: { product_id: item.id },
    });
    // publishing again changes nothing, not even the date "newest" sorts by
    expect(await products.publish(s.id, [item.id])).toEqual({ published: 0 });
    expect(
      (
        await db.productWeb.findUniqueOrThrow({
          where: { product_id: item.id },
        })
      ).published_at,
    ).toEqual(first.published_at);

    expect(await products.unpublish(s.id, [item.id])).toEqual({
      unpublished: 1,
    });
    expect(await publicSlugs(s)).toEqual([]);
    expect((await publicGet(s, '/products/linen-shirt-blue')).status).toBe(404);
    expect((await products.detail(s.id, item.id)).slug).toBe(
      'linen-shirt-blue',
    );
  });

  it('[BE-SPUB-011] {StoreProductsService.publish} (failure) a product without a category is refused and nothing of the batch is published', async () => {
    const s = await shop();
    const good = await product(s);
    const bad = await product(s, { name: 'Loose Item', categoryId: null });
    await expect(products.publish(s.id, [good.id, bad.id])).rejects.toThrow(
      'Give these a category before publishing: Loose Item.',
    );
    expect(await db.productWeb.count()).toBe(0);
  });

  it('[BE-SPUB-012] {StoreProductsService.publish} (failure) a product with no variant is refused', async () => {
    const s = await shop();
    const empty = await db.product.create({
      data: { consumer_id: s.id, name: 'Empty', category_id: s.category.id },
    });
    await expect(products.publish(s.id, [empty.id])).rejects.toThrow(
      'These have no variant to sell: Empty.',
    );
  });

  it('[BE-SPUB-013] {StoreProductsService.publish} (failure) the plan cap on published products holds, also when two publish at once', async () => {
    const s = await shop({ limit: 1 });
    const a = await product(s);
    const b = await product(s);
    await expect(products.publish(s.id, [a.id, b.id])).rejects.toThrow(
      'Your plan allows 1 products on the website and 0 are there now.',
    );
    const results = await Promise.allSettled([
      products.publish(s.id, [a.id]),
      products.publish(s.id, [b.id]),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(await db.productWeb.count({ where: { is_published: true } })).toBe(
      1,
    );
    expect((await products.list(s.id, {})).product_limit).toBe(1);
  });

  it('[BE-SPUB-014] {StoreProductsService.publish} (failure) (cross-tenant) another shop’s product is "not found" and stays off both websites', async () => {
    const s = await shop();
    const other = await shop();
    const theirs = await product(other);
    await expect(products.publish(s.id, [theirs.id])).rejects.toThrow(
      'Product not found.',
    );
    expect(await db.productWeb.count()).toBe(0);
  });

  it('[BE-SPUB-015] {StoreProductsService.unpublish} (happy-path) (cross-tenant) (failure) only the shop’s own products can be taken off; a foreign id is a 404 and changes nothing', async () => {
    const s = await shop();
    const other = await shop();
    const mine = await product(s);
    const theirs = await product(other);
    await products.publish(s.id, [mine.id]);
    await products.publish(other.id, [theirs.id]);
    await expect(
      products.unpublish(s.id, [mine.id, theirs.id]),
    ).rejects.toThrow('Product not found.');
    expect(await db.productWeb.count({ where: { is_published: true } })).toBe(
      2,
    );
    expect(await products.unpublish(s.id, [mine.id])).toEqual({
      unpublished: 1,
    });
    expect(await publicSlugs(other)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- list and detail

  it('[BE-SPUB-020] {StoreProductsService.list} (happy-path) (cross-tenant) lists only this shop’s products with web state, counts, search and the "not on the website" filter', async () => {
    const s = await shop();
    const other = await shop();
    await product(other, { name: 'Foreign Shirt' });
    const on = await product(s, { name: 'Alpha Shirt', price: 300 });
    await product(s, { name: 'Beta Trousers' });
    await products.publish(s.id, [on.id]);

    const all = await products.list(s.id, {});
    expect(all.items.map((item) => item.name)).toEqual([
      'Alpha Shirt',
      'Beta Trousers',
    ]);
    expect(all.counts).toEqual({ published: 1, not_published: 1 });
    expect(all.product_limit).toBeNull();
    expect(all.host).toBe(s.host);
    expect(all.items[0]).toMatchObject({
      is_published: true,
      slug: 'alpha-shirt',
      price_from: 300,
      price_to: 300,
      has_web_price: false,
      stock: 8,
    });
    expect(
      (await products.list(s.id, { state: 'unpublished' })).items.map(
        (item) => item.name,
      ),
    ).toEqual(['Beta Trousers']);
    expect((await products.list(s.id, { state: 'published' })).total).toBe(1);
    expect((await products.list(s.id, { search: 'trous' })).items).toHaveLength(
      1,
    );
  });

  it('[BE-SPUB-021] {StoreProductsService.list} (failure) the HTTP route needs the permission and the plan feature', async () => {
    const s = await shop();
    const noPermission = api(app).as(await s.tenant.user(['sales' as never]));
    expect((await noPermission.get('/consumer/store/products')).status).toBe(
      403,
    );
    const viewer = api(app).as(
      await s.tenant.user([GroupPermission.onlineStoreView]),
    );
    expect((await viewer.get('/consumer/store/products')).status).toBe(200);
    expect(
      (await viewer.get('/consumer/store/products?state=hidden')).status,
    ).toBe(400);
    const plain = await db.plan.create({
      data: {
        name: 'No store',
        price: 1,
        permissions: await everyPermission(),
      },
    });
    await consumers.update(s.id, { plan_id: plain.id });
    await clearCache();
    const refused = await viewer.get('/consumer/store/products');
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      "Your plan doesn't include Online Store.",
    );
  });

  it('[BE-SPUB-022] {StoreProductsService.detail} (happy-path) (cross-tenant) (failure) shows the web fields of an own product; another shop’s is 404', async () => {
    const s = await shop();
    const other = await shop();
    const item = await product(s, { name: 'Gamma', price: 250 });
    expect(await products.detail(s.id, item.id)).toMatchObject({
      name: 'Gamma',
      is_published: false,
      slug: null,
      suggested_slug: 'gamma',
      images: [],
      variants: [
        expect.objectContaining({ regular_price: 250, web_price: null }),
      ],
    });
    await expect(products.detail(other.id, item.id)).rejects.toMatchObject({
      status: 404,
    });
  });

  // ---------------------------------------------------------------- save

  it('[BE-SPUB-030] {StoreProductsService.save} (happy-path) description, size chart, SEO, "goes well with" and pictures reach the public product page', async () => {
    const s = await shop();
    const item = await product(s);
    const friend = await product(s, { name: 'Friend' });
    await products.publish(s.id, [item.id, friend.id]);
    const one = await picture(s, 'one');
    const two = await picture(s, 'two');
    const saved = await products.save(s.id, item.id, {
      slug: 'My Linen Shirt',
      web_description: 'Soft linen.',
      seo_title: 'Linen shirt',
      seo_description: 'Buy it.',
      size_chart_enabled: true,
      size_chart: { cols: ['Size', 'Chest'], rows: [['M', '40']] },
      ask_for_size: true,
      goes_well_with: [friend.id],
      images: [
        { media_id: two.media_id, alt: 'Back', variant_id: item.variant.id },
        { media_id: one.media_id },
      ],
    });
    expect(saved.slug).toBe('my-linen-shirt');
    const page = (await publicGet(s, '/products/my-linen-shirt')).body;
    expect(page).toMatchObject({
      description: 'Soft linen.',
      seo: { title: 'Linen shirt', description: 'Buy it.' },
      size_chart: { cols: ['Size', 'Chest'], rows: [['M', '40']] },
      ask_for_size: true,
      goes_well_with: [expect.objectContaining({ slug: 'friend' })],
    });
    expect(page.images.map((image: { id: number }) => image.id)).toEqual([
      two.media_id,
      one.media_id,
    ]);
    expect(page.images[0]).toMatchObject({
      alt: 'Back',
      variant_id: item.variant.id,
    });
    // a field that is not sent stays; an empty gallery removes the pictures
    await products.save(s.id, item.id, { images: [] });
    expect(await products.detail(s.id, item.id)).toMatchObject({
      web_description: 'Soft linen.',
      images: [],
    });
    await products.save(s.id, item.id, {
      web_description: null,
      size_chart: null,
    });
    expect(await products.detail(s.id, item.id)).toMatchObject({
      web_description: null,
      size_chart: null,
    });
  });

  it('[BE-SPUB-031] {StoreProductsService.save} (happy-path) renaming a published product keeps every earlier address pointing straight at the current one', async () => {
    const s = await shop();
    const item = await product(s, { name: 'Old Name' });
    await products.publish(s.id, [item.id]);
    await products.save(s.id, item.id, { slug: 'second' });
    await products.save(s.id, item.id, { slug: 'third' });
    for (const old of ['old-name', 'second']) {
      expect(await catalog.redirect(s.host, 'product', old)).toEqual({
        to_slug: 'third',
      });
    }
    // going back to an earlier address: it is a page again, not a redirect, and nothing loops
    await products.save(s.id, item.id, { slug: 'old-name' });
    await expect(
      catalog.redirect(s.host, 'product', 'old-name'),
    ).rejects.toMatchObject({ status: 404 });
    expect(await catalog.redirect(s.host, 'product', 'third')).toEqual({
      to_slug: 'old-name',
    });
  });

  it('[BE-SPUB-032] {StoreProductsService.save} (happy-path) a never-published product leaves no redirect, and a new product takes a free address over an old one', async () => {
    const s = await shop();
    const draft = await product(s, { name: 'Draft' });
    await products.save(s.id, draft.id, { slug: 'a' });
    await products.save(s.id, draft.id, { slug: 'b' });
    expect(await db.slugRedirect.count()).toBe(0);
    const live = await product(s, { name: 'Taken Over' });
    await products.publish(s.id, [live.id]);
    await products.save(s.id, live.id, { slug: 'moved' });
    const next = await product(s, { name: 'Taken over' });
    await products.publish(s.id, [next.id]);
    expect(await publicSlugs(s)).toContain('taken-over');
    await expect(
      catalog.redirect(s.host, 'product', 'taken-over'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('[BE-SPUB-033] {StoreProductsService.save} (failure) an address another product uses is refused', async () => {
    const s = await shop();
    const a = await product(s, { name: 'One' });
    const b = await product(s, { name: 'Two' });
    await products.publish(s.id, [a.id, b.id]);
    await expect(products.save(s.id, b.id, { slug: 'ONE' })).rejects.toThrow(
      SLUG_TAKEN,
    );
  });

  it('[BE-SPUB-034] {StoreProductsService.save} (failure) an address with no letter or number is refused', async () => {
    const s = await shop();
    const a = await product(s);
    await expect(products.save(s.id, a.id, { slug: ' -/- ' })).rejects.toThrow(
      'The web address needs at least one letter or number.',
    );
  });

  it('[BE-SPUB-035] {StoreProductsService.save} (failure) (cross-tenant) another shop’s product cannot be written', async () => {
    const s = await shop();
    const other = await shop();
    const theirs = await product(other);
    await expect(
      products.save(s.id, theirs.id, { web_description: 'mine now' }),
    ).rejects.toThrow('Product not found.');
    expect(await db.productWeb.count()).toBe(0);
  });

  it('[BE-SPUB-036] {StoreProductsService.save} (failure) (cross-tenant) "goes well with" takes only other products of the shop', async () => {
    const s = await shop();
    const other = await shop();
    const item = await product(s);
    const theirs = await product(other);
    for (const goes_well_with of [[theirs.id], [item.id]]) {
      await expect(
        products.save(s.id, item.id, { goes_well_with }),
      ).rejects.toThrow('Choose other products of your shop');
    }
  });

  it('[BE-SPUB-037] {StoreProductsService.save} (failure) (cross-tenant) a price or picture for a variant of another product is refused', async () => {
    const s = await shop();
    const item = await product(s);
    const sibling = await product(s);
    const pic = await picture(s);
    await expect(
      products.save(
        s.id,
        item.id,
        { prices: [{ variant_id: sibling.variant.id, web_price: 1 }] },
        publisher,
      ),
    ).rejects.toThrow('That variant does not belong to this product.');
    await expect(
      products.save(s.id, item.id, {
        images: [{ media_id: pic.media_id, variant_id: sibling.variant.id }],
      }),
    ).rejects.toThrow('That variant does not belong to this product.');
    expect(await db.variantWebPrice.count()).toBe(0);
  });

  it('[BE-SPUB-038] {StoreProductsService.save} (failure) (cross-tenant) another shop’s picture cannot be used', async () => {
    const s = await shop();
    const other = await shop();
    const item = await product(s);
    const theirs = await picture(other);
    await expect(
      products.save(s.id, item.id, {
        images: [{ media_id: theirs.media_id }],
      }),
    ).rejects.toThrow('A picture is no longer available.');
    expect(await db.productWebImage.count()).toBe(0);
  });

  it('[BE-SPUB-039] {StoreProductsService.save} (failure) a size chart whose rows do not match its columns is refused', async () => {
    const s = await shop();
    const item = await product(s);
    for (const size_chart of [
      { cols: ['A', 'B'], rows: [['1']] },
      { cols: [], rows: [] },
      { cols: ['A'], rows: [[2]] },
      { cols: 'A', rows: [] },
    ]) {
      await expect(
        products.save(s.id, item.id, { size_chart: size_chart }),
      ).rejects.toThrow('The size chart needs');
    }
  });

  // ---------------------------------------------------------------- web price

  it('[BE-SPUB-040] {StoreProductsService.save} (happy-path) a website price is what the catalogue lists, sorts by and quotes, while the regular price is untouched and no cost appears', async () => {
    const s = await shop();
    const dear = await product(s, { name: 'Dear', price: 900 });
    const cheap = await product(s, { name: 'Cheap', price: 100 });
    await products.publish(s.id, [dear.id, cheap.id]);
    await products.save(
      s.id,
      dear.id,
      { prices: [{ variant_id: dear.variant.id, web_price: 50.5 }] },
      publisher,
    );

    const list = await publicGet(s, '/products?sort=price_asc');
    expect(
      list.body.items.map((i: { slug: string; price_from: string }) => [
        i.slug,
        i.price_from,
      ]),
    ).toEqual([
      ['dear', '50.50'],
      ['cheap', '100.00'],
    ]);
    const detail = await publicGet(s, '/products/dear');
    expect(detail.body.variants[0].price).toBe('50.50');
    const quote = await quotes.quote(s.host, {
      items: [{ variant_id: dear.variant.id, qty: 2 }],
    });
    expect(quote.lines[0]).toMatchObject({
      unit_price: '50.50',
      line_total: '101.00',
    });
    for (const body of [list.body, detail.body, quote]) {
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/900|cost|wholesale|SECRETCODE|consumer_id/i);
      expect(text).not.toContain(String(COST));
      expect(text).not.toContain(String(WHOLESALE));
    }
    expect(
      Number(
        (
          await db.productVariant.findUniqueOrThrow({
            where: { id: dear.variant.id },
          })
        ).regular_price,
      ),
    ).toBe(900);
    expect(
      (await products.list(s.id, { search: 'Dear' })).items[0],
    ).toMatchObject({ price_from: 50.5, has_web_price: true });

    // null goes back to the regular price
    await products.save(
      s.id,
      dear.id,
      { prices: [{ variant_id: dear.variant.id, web_price: null }] },
      publisher,
    );
    expect((await catalog.detail(s.host, 'dear')).variants[0].price).toBe(
      '900.00',
    );
  });

  it('[BE-SPUB-041] {StoreProductsService.save} (failure) without the publish permission a website price cannot change, though the rest of the page can', async () => {
    const s = await shop();
    const item = await product(s, { price: 400 });
    const editor = api(app).as(await s.tenant.user(EDITOR));
    const refused = await editor.put(`/consumer/store/products/${item.id}`, {
      web_description: 'new',
      prices: [{ variant_id: item.variant.id, web_price: 1 }],
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(PRICE_NEEDS_PUBLISH);
    // all or nothing
    expect(await db.productWeb.count()).toBe(0);
    const ok = await editor.put(`/consumer/store/products/${item.id}`, {
      web_description: 'new',
      prices: [{ variant_id: item.variant.id, web_price: null }],
    });
    expect(ok.status).toBe(200);
    expect(
      (
        await editor.post('/consumer/store/products/publish', {
          product_ids: [item.id],
        })
      ).status,
    ).toBe(403);
    const manager = api(app).as(
      await s.tenant.user([...EDITOR, GroupPermission.onlineStorePublish]),
    );
    expect(
      (
        await manager.put(`/consumer/store/products/${item.id}`, {
          prices: [{ variant_id: item.variant.id, web_price: 350 }],
        })
      ).status,
    ).toBe(200);
    const bad = await manager.put(`/consumer/store/products/${item.id}`, {
      prices: [{ variant_id: item.variant.id, web_price: 0 }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain(
      'A website price must be more than zero.',
    );
    expect(
      (
        await manager.post('/consumer/store/products/publish', {
          product_ids: [],
        })
      ).body.message,
    ).toContain('Choose at least one product.');
  });

  // ---------------------------------------------------------------- what the POS may not break

  it('[BE-SPUB-050] {CategoryService.remove} (failure) a category with a published product cannot be deleted; after unpublishing it can', async () => {
    const s = await shop();
    const item = await product(s);
    await products.publish(s.id, [item.id]);
    await expect(categories.remove(s.category.id, s.id)).rejects.toMatchObject({
      status: 409,
      message:
        'A product in this category is on your website. Take it off the website or move it to another category first.',
    });
    expect(await db.category.count({ where: { id: s.category.id } })).toBe(1);
    await products.unpublish(s.id, [item.id]);
    await categories.remove(s.category.id, s.id);
    expect(await db.category.count({ where: { id: s.category.id } })).toBe(0);
  });

  it('[BE-SPUB-051] {ProductService.update} (failure) a published product cannot lose its category from the product screen', async () => {
    const s = await shop();
    const item = await product(s);
    await products.publish(s.id, [item.id]);
    await expect(
      posProducts.update(item.id, { category_id: null } as never, s.id, 1),
    ).rejects.toThrow('This product is on your website');
    await products.unpublish(s.id, [item.id]);
    await posProducts.update(item.id, { category_id: null } as never, s.id, 1);
    expect(
      (await db.product.findUniqueOrThrow({ where: { id: item.id } }))
        .category_id,
    ).toBeNull();
  });

  it('[BE-SPUB-052] {ProductService.update} (happy-path) a published product moved to a new category is listed under it on the website', async () => {
    const s = await shop();
    const item = await product(s);
    await products.publish(s.id, [item.id]);
    const next = await createCategory(db, {
      consumer_id: s.id,
      name: 'Winter',
    });
    await posProducts.update(
      item.id,
      { category_id: next.id } as never,
      s.id,
      1,
    );
    expect((await catalog.categories(s.host)).map((row) => row.slug)).toEqual([
      'winter',
    ]);
  });

  // ---------------------------------------------------------------- collections

  it('[BE-SPUB-060] {StoreCollectionsService.list} (happy-path) (cross-tenant) every own category and tag has a web row; tags stay hidden until shown', async () => {
    const s = await shop();
    const other = await shop();
    await db.tag.create({ data: { consumer_id: other.id, name: 'theirs' } });
    const item = await product(s, { tags: ['supplier-x'] });
    await products.publish(s.id, [item.id]);
    // an internal tag never reaches the public by publishing
    expect(await catalog.tags(s.host)).toEqual([]);
    expect(
      (await publicGet(s, `/products/${(await publicSlugs(s))[0]}`)).body.tags,
    ).toEqual([]);

    const list = await collections.list(s.id);
    expect(list.categories).toEqual([
      expect.objectContaining({
        name: 'Summer Wear',
        slug: 'summer-wear',
        is_visible: true,
        published_count: 1,
      }),
    ]);
    expect(list.tags).toEqual([
      expect.objectContaining({
        name: 'supplier-x',
        is_visible: false,
        published_count: 1,
      }),
    ]);
  });

  it('[BE-SPUB-061] {StoreCollectionsService.update} (happy-path) visibility, order, cover and a renamed address (with its redirect) reach the public site', async () => {
    const s = await shop();
    const item = await product(s, { tags: ['Cotton'] });
    await products.publish(s.id, [item.id]);
    const cover = await picture(s, 'cover');
    const tagId = (
      await db.tag.findFirstOrThrow({ where: { consumer_id: s.id } })
    ).id;
    await collections.update(s.id, 'tag', tagId, { is_visible: true });
    expect((await catalog.tags(s.host)).map((t) => t.slug)).toEqual(['cotton']);
    await collections.update(s.id, 'category', s.category.id, {
      slug: 'Summer 2026',
      position: 3,
      cover_media_id: cover.media_id,
    });
    expect(await catalog.categories(s.host)).toEqual([
      expect.objectContaining({
        slug: 'summer-2026',
        position: 3,
        cover: expect.objectContaining({ id: cover.media_id }),
      }),
    ]);
    expect(await catalog.redirect(s.host, 'category', 'summer-wear')).toEqual({
      to_slug: 'summer-2026',
    });
    await collections.update(s.id, 'category', s.category.id, {
      is_visible: false,
    });
    expect(await catalog.categories(s.host)).toEqual([]);
  });

  it('[BE-SPUB-062] {StoreCollectionsService.update} (failure) (cross-tenant) foreign ids, foreign pictures and a taken address are refused', async () => {
    const s = await shop();
    const other = await shop();
    const second = await createCategory(db, {
      consumer_id: s.id,
      name: 'Second',
    });
    await collections.list(s.id);
    await expect(
      collections.update(s.id, 'category', other.category.id, { position: 1 }),
    ).rejects.toThrow('Category not found.');
    await expect(
      collections.update(s.id, 'tag', 999999, { position: 1 }),
    ).rejects.toThrow('Tag not found.');
    await expect(
      collections.update(s.id, 'category', second.id, { slug: 'summer-wear' }),
    ).rejects.toThrow('Another category already uses this web address.');
    const theirs = await picture(other);
    await expect(
      collections.update(s.id, 'category', second.id, {
        cover_media_id: theirs.media_id,
      }),
    ).rejects.toThrow('A picture is no longer available.');
    await expect(
      collections.update(s.id, 'category', second.id, { slug: '--' }),
    ).rejects.toThrow('at least one letter or number');
  });

  // ---------------------------------------------------------------- media

  it('[BE-SPUB-070] {StoreMediaService.register} (happy-path) records an upload in the shop’s folder once', async () => {
    const s = await shop();
    const dto = {
      public_id: `consumers/${s.id}/store/abc123`,
      format: 'png',
      bytes: 10,
      width: 20,
      height: 30,
      alt: ' Front ',
    };
    const actor = { permissions: [GroupPermission.onlineStoreSeo] };
    const first = await media.register(s.id, dto, actor);
    const again = await media.register(s.id, dto, actor);
    expect(again.media_id).toBe(first.media_id);
    expect(first.alt).toBe('Front');
    expect(first.url).toContain(`consumers/${s.id}/store/abc123`);
    expect(await db.storeMedia.count()).toBe(1);
  });

  it('[BE-SPUB-071] {StoreMediaService.register} (failure) (cross-tenant) another shop’s folder, other folders, path tricks and users without an editing permission are refused', async () => {
    const s = await shop();
    const other = await shop();
    const base = { format: 'jpg', bytes: 10, width: 20, height: 30 };
    const actor = { permissions: [GroupPermission.onlineStoreProductsEdit] };
    for (const public_id of [
      `consumers/${other.id}/store/x`,
      `consumers/${s.id}/products/x`,
      `consumers/${s.id}/store/../x`,
      `consumers/${s.id}/store/`,
      `consumers/${s.id}/store/a/b`,
      'posbuzz/x',
    ]) {
      await expect(
        media.register(s.id, { ...base, public_id }, actor),
      ).rejects.toThrow('That picture was not uploaded for your shop.');
    }
    await expect(
      media.register(
        s.id,
        { ...base, public_id: `consumers/${s.id}/store/x` },
        { permissions: [GroupPermission.onlineStoreView] },
      ),
    ).rejects.toThrow('permission');
    expect(await db.storeMedia.count()).toBe(0);
    const viewer = api(app).as(
      await s.tenant.user([
        GroupPermission.onlineStoreProductsEdit,
        ...EDITOR.slice(0, 1),
      ]),
    );
    const pdf = await viewer.post('/consumer/store/media', {
      ...base,
      format: 'pdf',
      public_id: `consumers/${s.id}/store/x`,
    });
    expect(pdf.status).toBe(400);
    expect(pdf.body.message).toContain('Upload a JPG, PNG or WEBP picture.');
  });

  // ---------------------------------------------------------------- default roles

  /** A plan with the Online Store feature and every permission */
  async function fullPlan() {
    n += 1;
    return db.plan.create({
      data: {
        name: `Full plan ${n}`,
        price: 10,
        features: { create: [{ feature_key: 'online_store' }] },
        permissions: await everyPermission(),
      },
    });
  }
  const move = async (tenant: Tenant, planId: number) => {
    await consumers.update(tenant.consumer.id, { plan_id: planId });
    await clearCache();
  };
  const roleActions = async (consumerId: number, name: string) =>
    (
      await db.role.findUnique({
        where: { consumer_id_name: { consumer_id: consumerId, name } },
        include: { permissions: { include: { permission: true } } },
      })
    )?.permissions
      .map((row) => row.permission.action)
      .sort();

  it('[BE-SPUB-080] {StoreService.ensureStore} (happy-path) turning the Online Store on creates Store Manager, Store Editor and Order Handler with only what the plan includes', async () => {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    await move(tenant, (await fullPlan()).id);
    // Viewing and managing are separate keys since D-110: both order roles see and manage web orders and see their payments;
    // refunds, the payment settings and the order-message switches are left to the Admin
    expect(await roleActions(id, 'Store Manager')).toEqual([
      'online_store.marketing',
      'online_store.offers',
      'online_store.orders',
      'online_store.orders.view',
      'online_store.payments.view',
      'online_store.products.edit',
      'online_store.publish',
      'online_store.seo',
      'online_store.storefront.edit',
      'online_store.view',
      'promotions.manage',
      'promotions.view',
      'sales',
    ]);
    expect(await roleActions(id, 'Store Editor')).toEqual([
      'online_store.products.edit',
      'online_store.storefront.edit',
      'online_store.view',
    ]);
    expect(await roleActions(id, 'Order Handler')).toEqual([
      'online_store.orders',
      'online_store.orders.view',
      'online_store.payments.view',
      'online_store.view',
      'sales',
    ]);
  });

  it('[BE-SPUB-081] {StoreService.ensureStore} (happy-path) a deleted default role is never made again, and the feature coming back restores the rest', async () => {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    const plan = await fullPlan();
    await move(tenant, plan.id);
    await db.role.deleteMany({
      where: { consumer_id: id, name: 'Order Handler' },
    });
    await store.ensureStore(id);
    expect(await roleActions(id, 'Order Handler')).toBeUndefined();

    await move(tenant, tenant.plan.id);
    expect(await roleActions(id, 'Store Editor')).toEqual([]);
    await move(tenant, plan.id);
    expect(await roleActions(id, 'Store Editor')).toHaveLength(3);
    expect(await roleActions(id, 'Order Handler')).toBeUndefined();
  });

  it('[BE-SPUB-082] {StoreService.ensureStore} (happy-path) a shop that had the Online Store before the roles gets them on its next visit, and a role it made under the same name is left alone', async () => {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const id = tenant.consumer.id;
    await db.role.create({ data: { consumer_id: id, name: 'Store Editor' } });
    const plan = await fullPlan();
    await db.consumer.update({ where: { id }, data: { plan_id: plan.id } });
    await clearCache();
    await store.ensureStore(id);
    expect(await roleActions(id, 'Store Manager')).toContain(
      'online_store.publish',
    );
    expect(await roleActions(id, 'Store Editor')).toEqual([]);
  });
});
