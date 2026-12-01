import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as request from 'supertest';
import { ConsumerService } from '../../../src/admin/consumer/services/consumer.service';
import { ConfigService } from '../../../src/config/config.service';
import { signStoreHost } from '../../../src/store/store-host';
import { StoreService } from '../../../src/store/store.service';
import {
  createBatch,
  createCategory,
  createTenant,
  createVariant,
  seedPermissionCatalog,
} from '../../factories';
import { createTestApp } from '../../helpers/app';
import { disconnect, getPrisma, resetDb } from '../../helpers/db';

// Shared with storefront/src/test/contract.test.tsx. Rewrite with UPDATE_CONTRACTS=1 and review the diff.
const FILE = resolve(
  __dirname,
  '../../../../contracts/storefront/responses.json',
);
const HOST = 'contract-shop.localhost';
const FIXED_DATE = '2026-01-01T00:00:00.000Z';
const ID_KEYS = new Set(['id', 'variant_id', 'shop_id']);

/** Database ids and clock times differ between runs: ids become 1, 2, 3 in the order met, times one fixed instant */
function stable(value: unknown, ids = new Map<number, number>()): unknown {
  if (Array.isArray(value)) return value.map((item) => stable(item, ids));
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
      ? FIXED_DATE
      : value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (ID_KEYS.has(key) && typeof item === 'number') {
        if (!ids.has(item)) ids.set(item, ids.size + 1);
        return [key, ids.get(item)];
      }
      return [key, stable(item, ids)];
    }),
  );
}

describe('storefront API contract (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    await resetDb();
    await seedPermissionCatalog(db);
    context = await createTestApp();
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });

  async function scenario() {
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    const tenant = await createTenant(db, {
      subdomain: 'contract-shop',
      maxBranches: 2,
    });
    const id = tenant.consumer.id;
    await db.consumer.update({
      where: { id },
      data: { company_name: 'Contract Shop' },
    });
    const plan = await db.plan.create({
      data: {
        name: 'Storefront contract plan',
        price: 10,
        features: { create: [{ feature_key: 'online_store' }] },
      },
    });
    await get(ConsumerService).update(id, { plan_id: plan.id });
    await get(StoreService).publish(id);
    const online = await db.branch.findFirstOrThrow({
      where: { consumer_id: id, is_online: true },
    });
    await db.storeDeliverySetting.update({
      where: { consumer_id: id },
      data: { free_over: 3000 },
    });

    const media = (publicId: string, kind: 'PRODUCT' | 'SITE') =>
      db.storeMedia.create({
        data: {
          consumer_id: id,
          kind,
          cloudinary_public_id: publicId,
          width: 800,
          height: 1000,
          alt: publicId,
        },
      });
    const hero = await media('contract/hero', 'SITE');
    const picture = await media('contract/panjabi', 'PRODUCT');
    // Publishing made a first version; this scenario fills in its content
    const { published_version_id } = await db.store.findUniqueOrThrow({
      where: { consumer_id: id },
    });
    await db.storefrontVersion.update({
      where: { id: published_version_id! },
      data: {
        data: {
          schema_version: 1,
          site: { name: 'Contract Shop', tagline: 'For both sides' },
          menu: [{ label: 'Shop', href: '/products' }],
          home: {
            sections: [
              {
                id: 'hero',
                type: 'hero',
                enabled: true,
                settings: { title: 'Hello', media_id: hero.id },
              },
            ],
          },
          chat: { whatsapp: '+8801700000000', messenger_page: '' },
        },
      },
    });

    const category = await createCategory(db, {
      consumer_id: id,
      name: 'Panjabi',
    });
    await db.categoryWeb.create({
      data: { consumer_id: id, category_id: category.id, slug: 'panjabi' },
    });
    const tag = await db.tag.create({ data: { consumer_id: id, name: 'Eid' } });
    await db.tagWeb.create({
      data: { consumer_id: id, tag_id: tag.id, slug: 'eid' },
    });
    const product = await db.product.create({
      data: {
        consumer_id: id,
        name: 'Cotton Panjabi',
        description: 'Soft cotton.',
        category_id: category.id,
        tax: 5,
        tax_method: 'EXCLUSIVE',
        tags: { create: [{ tag_id: tag.id }] },
      },
    });
    const variants = [];
    for (const [index, spec] of [
      { name: 'M', price: 1250, stock: 20 },
      { name: 'L', price: 1350, stock: 2 },
    ].entries()) {
      const variant = await createVariant(db, tenant, {
        product_id: product.id,
        name: spec.name,
        sku: `CP-${spec.name}`,
        regular_price: spec.price,
        is_default: index === 0,
      });
      await createBatch(db, tenant, {
        variant_id: variant.id,
        branch_id: online.id,
        quantity: spec.stock,
      });
      variants.push(variant);
    }
    await db.productWeb.create({
      data: {
        consumer_id: id,
        product_id: product.id,
        slug: 'cotton-panjabi',
        is_published: true,
        published_at: new Date(),
        size_chart_enabled: true,
        size_chart: { cols: ['Size'], rows: [['M']] },
      },
    });
    await db.productWebImage.create({
      data: {
        consumer_id: id,
        product_id: product.id,
        media_id: picture.id,
        position: 0,
      },
    });
    await db.slugRedirect.create({
      data: {
        consumer_id: id,
        entity: 'PRODUCT',
        from_slug: 'old-panjabi',
        to_slug: 'cotton-panjabi',
      },
    });
    return variants;
  }

  it('[BE-SFCON-001] the answers the storefront is built on are the recorded ones', async () => {
    const variants = await scenario();
    const secret = context.moduleRef.get(ConfigService, {
      strict: false,
    }).storeInternalSecret;
    const signed = () => {
      const timestamp = Math.floor(Date.now() / 1000);
      return {
        'X-Store-Host': HOST,
        'X-Store-Timestamp': String(timestamp),
        'X-Store-Signature': signStoreHost(HOST, timestamp, secret),
      };
    };
    const server = () => request(context.app.getHttpServer());
    const call = async (path: string, body?: object) => {
      const url = `/api/v1/public/store${path}`;
      const pending = body ? server().post(url).send(body) : server().get(url);
      const response = await pending.set('Host', 'localhost').set(signed());
      return { status: response.status, body: response.body as unknown };
    };

    const order = {
      idempotency_key: 'contract-order-key-0001',
      items: [{ variant_id: variants[0].id, qty: 2 }],
      customer: { name: 'Rina Akter', phone: '01712000001' },
      address: {
        line: 'House 5, Road 3, Dhanmondi',
        area: 'INSIDE_DHAKA',
        district: 'Dhaka',
        note: 'Call at the gate',
      },
      payment_method: 'COD',
      consent: { terms: true, marketing: false },
    };
    const recorded = stable({
      resolve: await call(`/resolve?host=${HOST}`),
      config: await call('/config'),
      categories: await call('/categories'),
      tags: await call('/tags'),
      products: await call('/products'),
      product: await call('/products/cotton-panjabi'),
      productMissing: await call('/products/old-panjabi'),
      slugRedirect: await call('/slug-redirects/product/old-panjabi'),
      sitemap: await call('/sitemap-data'),
      quote: await call('/quote', {
        items: [
          { variant_id: variants[0].id, qty: 1 },
          { variant_id: variants[1].id, qty: 3 },
        ],
        area: 'OUTSIDE_DHAKA',
      }),
      quoteRefused: await call('/quote', {
        items: [{ variant_id: 2147483647, qty: 1 }],
      }),
      order: await call('/orders', order),
      orderReplay: await call('/orders', order),
      orderRefused: await call('/orders', { ...order, total: '1.00' }),
      orderStock: await call('/orders', {
        ...order,
        idempotency_key: 'contract-order-key-0002',
        customer: { name: 'Nusrat Jahan', phone: '01712000002' },
        items: [{ variant_id: variants[1].id, qty: 5 }],
      }),
      track: await call('/orders/track?order=W-1001&phone=%2B8801712000001'),
      trackMissing: await call('/orders/track?order=W-1001&phone=01799999999'),
    });

    if (process.env.UPDATE_CONTRACTS === '1') {
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, `${JSON.stringify(recorded, null, 2)}\n`);
    }
    expect(recorded).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });
});
