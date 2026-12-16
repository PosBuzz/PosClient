import { NestExpressApplication } from '@nestjs/platform-express';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { GroupPermission } from '../../src/common/features/permission-catalog';
import { StoreCollectionsService } from '../../src/store/store-collections.service';
import { StoreMediaService } from '../../src/store/store-media.service';
import { StorePublicService } from '../../src/store/store-public.service';
import {
  SITE_CHANGED,
  SITE_NEEDS_EDIT,
  SITE_NEEDS_SEO,
  StoreSiteService,
} from '../../src/store/store-site.service';
import { StoreService } from '../../src/store/store.service';
import { createTenant, seedPermissionCatalog } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const EVERY = {
  permissions: [
    GroupPermission.onlineStoreStorefrontEdit,
    GroupPermission.onlineStoreSeo,
  ] as string[],
};

describe('online store site editing (real Postgres)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
  let store: StoreService;
  let site: StoreSiteService;
  let media: StoreMediaService;
  let publicStore: StorePublicService;
  let collections: StoreCollectionsService;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    consumers = get(ConsumerService);
    store = get(StoreService);
    site = get(StoreSiteService);
    media = get(StoreMediaService);
    publicStore = get(StorePublicService);
    collections = get(StoreCollectionsService);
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

  /** Every permission there is, so the roles the tests make stay within the plan (INV-23) */
  const everyPermission = async () => ({
    create: (await db.permission.findMany({ select: { id: true } })).map(
      (permission) => ({ permission_id: permission.id }),
    ),
  });

  async function shop() {
    const tenant = await createTenant(db, { maxBranches: 2 });
    n += 1;
    const plan = await db.plan.create({
      data: {
        name: `Site plan ${n}`,
        price: 10,
        features: { create: [{ feature_key: 'online_store' }] },
        permissions: await everyPermission(),
      },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await store.ensureStore(tenant.consumer.id);
    return {
      tenant,
      id: tenant.consumer.id,
      host: `${tenant.consumer.subdomain}.localhost`,
    };
  }

  const picture = (consumerId: number) =>
    media.register(
      consumerId,
      {
        public_id: `consumers/${consumerId}/store/p${(n += 1)}`,
        format: 'jpg',
        bytes: 100,
        width: 10,
        height: 10,
      },
      EVERY,
    );

  /** Loads the draft, changes it and saves it */
  async function edit(
    consumerId: number,
    change: (data: Record<string, any>) => void,
    actor: { permissions: string[] } = EVERY,
  ) {
    const current = await site.get(consumerId);
    const data = structuredClone(current.data) as Record<string, any>;
    change(data);
    return site.save(
      consumerId,
      { data, base_revision: current.revision },
      actor,
    );
  }

  it('[BE-SITE-001] {StoreSiteService.get} (happy-path) (cross-tenant) returns this shop’s draft with its pickers and says it was never published', async () => {
    const s = await shop();
    const other = await shop();
    await db.category.create({ data: { consumer_id: s.id, name: 'Bags' } });
    await db.category.create({
      data: { consumer_id: other.id, name: 'Secret' },
    });
    const result = await site.get(s.id);
    expect(result).toMatchObject({
      status: 'DRAFT',
      host: s.host,
      published_at: null,
      has_unpublished_changes: true,
      categories: [{ name: 'Bags', slug: 'bags' }],
      tags: [],
      media: {},
    });
    expect((result.data as any).site.name).toBe(s.tenant.consumer.company_name);
    expect(result.revision).toMatch(/^[0-9a-f]{32}$/);
  });

  it('[BE-SITE-002] {StoreSiteService.get} (failure) a shop that does not exist is a 404', async () => {
    await expect(site.get(999999)).rejects.toMatchObject({ status: 404 });
  });

  it('[BE-SITE-010] {StoreSiteService.save} (happy-path) every tab is saved as a draft, trimmed, and shown to visitors only after publishing, with the pictures it names', async () => {
    const s = await shop();
    await store.publish(s.id);
    const logo = await picture(s.id);
    const hero = await picture(s.id);
    const saved = await edit(s.id, (data) => {
      data.site = {
        name: ' Rupkotha ',
        tagline: 'Hand made',
        logo_media_id: logo.media_id,
      };
      data.theme = {
        preset: 'modern',
        primary_color: '#aa0000',
        accent_color: '#00aa00',
        font: 'bangla',
      };
      data.header = { show_search: false, announcement: 'Eid sale' };
      data.menu = [{ label: 'Bags', href: '/categories/bags' }];
      data.home = {
        sections: [
          {
            id: 'h',
            type: 'hero',
            enabled: true,
            settings: {
              title: 'Welcome ',
              media_id: hero.media_id,
              button_label: 'Shop',
              button_href: '/products',
            },
          },
          {
            id: 'p',
            type: 'products',
            enabled: false,
            settings: { limit: 8, category: 'bags' },
          },
        ],
      };
      data.about = { title: 'About', body: 'Line one\nLine two\n' };
      data.footer = {
        text: 'Dhaka',
        links: [{ label: 'FB', href: 'https://facebook.com/x' }],
      };
      data.chat = { whatsapp: '+8801712345678', messenger_page: 'rupkotha' };
      data.seo = { title: 'Rupkotha', description: 'Bags', og_media_id: null };
    });
    expect(saved.has_unpublished_changes).toBe(true);
    expect((saved.data as any).site.name).toBe('Rupkotha');
    expect(saved.media[logo.media_id].url).toContain('/store/');

    // visitors still see the published copy
    expect(
      ((await publicStore.site(s.host)).published_version!.data as any).site
        .name,
    ).toBe(s.tenant.consumer.company_name);
    await store.publish(s.id);
    const live = (await publicStore.site(s.host)).published_version!;
    expect(live.data).toMatchObject({
      theme: { preset: 'modern', font: 'bangla' },
      header: { show_search: false, announcement: 'Eid sale' },
      about: { body: 'Line one\nLine two' },
      home: {
        sections: [{ settings: { title: 'Welcome' } }, { enabled: false }],
      },
    });
    expect(Object.keys(live.media).map(Number).sort()).toEqual(
      [logo.media_id, hero.media_id].sort(),
    );
    expect((await site.get(s.id)).has_unpublished_changes).toBe(false);
  });

  it('[BE-SITE-011] {StoreSiteService.save} (failure) unknown section settings, unsafe links, bad colours and long text are refused in plain words and nothing changes', async () => {
    const s = await shop();
    const before = await site.get(s.id);
    const section = (settings: object) => (data: any) => {
      data.home.sections = [{ id: 'a', type: 'hero', settings }];
    };
    for (const change of [
      section({ html: '<script>' }),
      section({ href: 'javascript:alert(1)' }),
      section({ button_href: '//evil.example' }),
      section({ limit: 99 }),
      section({ title: 'x'.repeat(121) }),
      (data: any) => (data.menu = [{ label: 'x', href: '/\\evil' }]),
      (data: any) => (data.theme.primary_color = 'red'),
      (data: any) => (data.extra = true),
      (data: any) =>
        (data.home.sections = [
          { id: 'a', type: 'text' },
          { id: 'a', type: 'text' },
        ]),
    ]) {
      const error = await edit(s.id, change).catch((e) => e);
      expect(error.status).toBe(400);
      expect(error.message).toMatch(/^The site content is not valid: /);
      expect(error.message).not.toMatch(/"|home\.sections|settings\./);
      expect(error.message.length).toBeLessThanOrEqual(200);
    }
    expect((await site.get(s.id)).revision).toBe(before.revision);
  });

  it('[BE-SITE-012] {StoreSiteService.save} (failure) saving over someone else’s change is a 409', async () => {
    const s = await shop();
    const loaded = await site.get(s.id);
    await edit(s.id, (data) => (data.site.tagline = 'first'));
    await expect(
      site.save(
        s.id,
        { data: loaded.data, base_revision: loaded.revision },
        EVERY,
      ),
    ).rejects.toThrow(SITE_CHANGED);
  });

  it('[BE-SITE-013] {StoreSiteService.save} (failure) (cross-tenant) another shop’s picture cannot be named, so it can never be shown', async () => {
    const s = await shop();
    const other = await shop();
    const theirs = await picture(other.id);
    await expect(
      edit(s.id, (data) => (data.site.logo_media_id = theirs.media_id)),
    ).rejects.toThrow('A picture is no longer available.');
  });

  it('[BE-SITE-014] {StoreSiteService.save} (failure) the SEO tab needs the SEO permission and every other tab needs Edit storefront', async () => {
    const s = await shop();
    const editor = { permissions: [GroupPermission.onlineStoreStorefrontEdit] };
    const seo = { permissions: [GroupPermission.onlineStoreSeo] };
    await expect(
      edit(s.id, (data) => (data.seo.title = 'x'), editor),
    ).rejects.toThrow(SITE_NEEDS_SEO);
    await expect(
      edit(s.id, (data) => (data.site.tagline = 'x'), seo),
    ).rejects.toThrow(SITE_NEEDS_EDIT);
    await edit(s.id, (data) => (data.seo.title = 'ok'), seo);
    await edit(s.id, (data) => (data.site.tagline = 'ok'), editor);

    // a viewer can read over HTTP but every save is refused
    const viewer = api(app).as(
      await s.tenant.user([GroupPermission.onlineStoreView]),
    );
    const loaded = await viewer.get('/consumer/store/site');
    expect(loaded.status).toBe(200);
    const refused = await viewer.put('/consumer/store/site', {
      data: { ...loaded.body.data, about: { title: 'x', body: '' } },
      base_revision: loaded.body.revision,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(SITE_NEEDS_EDIT);
    const missing = await viewer.put('/consumer/store/site', {});
    expect(missing.status).toBe(400);
  });

  it('[BE-SITE-015] {StoreSiteService.save} (failure) content past the size cap is refused', async () => {
    const s = await shop();
    await expect(
      edit(s.id, (data) => {
        data.home.sections = Array.from({ length: 25 }, (_, i) => ({
          id: `s${i}`,
          type: 'text',
          settings: { body: 'ক'.repeat(2000) },
        }));
      }),
    ).rejects.toThrow('The site content is too large.');
  });

  it('[BE-SITE-020] {StoreSiteService.versions} (happy-path) (cross-tenant) lists the live and replaced versions of this shop only', async () => {
    const s = await shop();
    const other = await shop();
    await store.publish(other.id);
    expect(await site.versions(s.id)).toEqual([]);
    await store.publish(s.id, { userId: s.tenant.adminUser.id });
    await edit(s.id, (data) => (data.site.tagline = 'two'));
    await store.publish(s.id);
    const list = await site.versions(s.id);
    expect(list.map((v) => [v.is_live, v.published_by])).toEqual([
      [true, null],
      [false, 'Tenant Admin'],
    ]);
  });

  it('[BE-SITE-021] {StoreSiteService.versions} (failure) the route needs the view permission', async () => {
    const s = await shop();
    const none = api(app).as(await s.tenant.user(['sales' as never]));
    expect((await none.get('/consumer/store/versions')).status).toBe(403);
  });

  it('[BE-SITE-030] {StoreSiteService.restore} (happy-path) an earlier version comes back into the draft and goes live only when published', async () => {
    const s = await shop();
    await edit(s.id, (data) => (data.site.tagline = 'first'));
    await store.publish(s.id);
    await edit(s.id, (data) => (data.site.tagline = 'second'));
    await store.publish(s.id);
    const [, old] = await site.versions(s.id);
    const restored = await site.restore(s.id, old.id);
    expect((restored.data as any).site.tagline).toBe('first');
    expect(restored.has_unpublished_changes).toBe(true);
    expect(
      ((await publicStore.site(s.host)).published_version!.data as any).site
        .tagline,
    ).toBe('second');
  });

  it('[BE-SITE-031] {StoreSiteService.restore} (failure) (cross-tenant) another shop’s version, the draft itself and unknown ids are 404; publish permission is required', async () => {
    const s = await shop();
    const other = await shop();
    await store.publish(other.id);
    const [theirs] = await site.versions(other.id);
    const draft = await db.storefrontVersion.findFirstOrThrow({
      where: { consumer_id: s.id, status: 'DRAFT' },
    });
    for (const id of [theirs.id, draft.id, 999999]) {
      await expect(site.restore(s.id, id)).rejects.toThrow(
        'Version not found.',
      );
    }
    const editor = api(app).as(
      await s.tenant.user([
        GroupPermission.onlineStoreView,
        GroupPermission.onlineStoreStorefrontEdit,
      ]),
    );
    expect(
      (await editor.post(`/consumer/store/versions/${theirs.id}/restore`))
        .status,
    ).toBe(403);
  });

  it('[BE-SITE-040] {StoreCollectionsService.list} (happy-path) the editor offers only visible categories and tags', async () => {
    const s = await shop();
    const tag = await db.tag.create({
      data: { consumer_id: s.id, name: 'New In' },
    });
    expect((await site.get(s.id)).tags).toEqual([]);
    await collections.update(s.id, 'tag', tag.id, { is_visible: true });
    expect((await site.get(s.id)).tags).toEqual([
      { name: 'New In', slug: 'new-in' },
    ]);
  });
});
