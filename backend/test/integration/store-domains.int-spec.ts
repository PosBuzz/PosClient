import { NestExpressApplication } from '@nestjs/platform-express';
import * as request from 'supertest';
import { ConsumerService } from '../../src/admin/consumer/services/consumer.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { ConfigService } from '../../src/config/config.service';
import {
  CLOUDFLARE_HOSTNAMES,
  CloudflareError,
} from '../../src/store/domains/cloudflare-hostnames';
import { InMemoryCloudflareHostnames } from '../../src/store/domains/cloudflare-hostnames.mock';
import {
  CLAIM_EXPIRES_MS,
  StoreDomainSyncService,
  WAITING_GIVE_UP_MS,
} from '../../src/store/domains/store-domain-sync.service';
import { signStoreHost } from '../../src/store/store-host';
import { StoreService } from '../../src/store/store.service';
import { StorefrontRevalidateService } from '../../src/store/storefront-revalidate.service';
import {
  createAdmin,
  createTenant,
  seedPermissionCatalog,
  Tenant,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';

const SETTINGS = ['online_store.view', 'online_store.settings'];

describe('custom domains and SEO settings (real Postgres, mock Cloudflare)', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let consumers: ConsumerService;
  let sync: StoreDomainSyncService;
  let cf: InMemoryCloudflareHostnames;
  let store: StoreService;
  let secret: string;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp();
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T): T =>
      context.moduleRef.get(token, { strict: false });
    consumers = get(ConsumerService);
    sync = get(StoreDomainSyncService);
    cf = context.moduleRef.get(CLOUDFLARE_HOSTNAMES, { strict: false });
    store = get(StoreService);
    secret = get(ConfigService).storeInternalSecret;
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    cf.state.reset();
    await resetDb();
    await seedPermissionCatalog(db);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  /** A shop on a plan with the Online Store and, unless told otherwise, custom domains (limit null = unlimited) */
  async function shop(opts: { domains?: boolean; limit?: number | null } = {}) {
    const tenant = await createTenant(db, { maxBranches: 2 });
    const permissions = await db.permission.findMany({
      where: {
        OR: [
          { action: { startsWith: 'online_store.' } },
          { action: { in: ['branches', 'sales', 'users'] } },
        ],
      },
    });
    n += 1;
    const features: { feature_key: string; limit_value: number | null }[] = [
      { feature_key: 'online_store', limit_value: null },
    ];
    if (opts.domains !== false) {
      features.push({
        feature_key: 'online_store.custom_domains',
        limit_value: opts.limit ?? null,
      });
    }
    const plan = await db.plan.create({
      data: {
        name: `Domain plan ${n}`,
        price: 10,
        permissions: {
          create: permissions.map((p) => ({ permission_id: p.id })),
        },
        features: { create: features },
      },
    });
    await consumers.update(tenant.consumer.id, { plan_id: plan.id });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    await store.ensureStore(tenant.consumer.id);
    return tenant;
  }
  const staff = async (tenant: Tenant, permissions = SETTINGS) =>
    api(app).as(await tenant.user(permissions as never[]));
  const host = (tenant: Tenant) => `${tenant.consumer.subdomain}.localhost`;
  const sign = (h: string) => {
    const at = Math.floor(Date.now() / 1000);
    return {
      'X-Store-Host': h,
      'X-Store-Timestamp': String(at),
      'X-Store-Signature': signStoreHost(h, at, secret),
    };
  };
  const resolve = (h: string, query = '') =>
    request(app.getHttpServer())
      .get(`/api/v1/public/store/resolve?host=${h}${query}`)
      .set('Host', 'localhost')
      .set(sign(h));
  const rowOf = (hostname: string) =>
    db.storeDomain.findUniqueOrThrow({ where: { hostname } });
  /** Polls as if `ms` had passed since the last poll, as often as `times` */
  async function poll(times: number, startMs = 0, stepMs = 61_000) {
    for (let i = 0; i < times; i += 1) {
      await sync.pollDue(new Date(Date.now() + startMs + (i + 1) * stepMs));
    }
  }

  it('[BE-DOM-100] {StoreDomainsService.add} (happy-path) a new address starts Waiting for DNS with the records to add in plain words, and is audited', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    const res = await s.post('/consumer/store/domains', {
      hostname: 'https://WWW.Rupkotha.com/',
    });
    expect(res.status).toBe(201);
    const added = res.body.domains.find(
      (d: { kind: string }) => d.kind === 'CUSTOM',
    );
    expect(added).toMatchObject({
      hostname: 'www.rupkotha.com',
      status: 'WAITING_DNS',
      status_text: 'Waiting for DNS',
      is_primary: false,
    });
    const records = added.instructions.records;
    expect(records[0]).toMatchObject({
      type: 'CNAME',
      name: 'www.rupkotha.com',
      value: 'customers.localhost',
    });
    // All three records are on the first screen: the CNAME, the ownership TXT and the certificate TXT
    expect(records.map((r: { type: string }) => r.type)).toEqual([
      'CNAME',
      'TXT',
      'TXT',
    ]);
    expect(records[1].name).toBe('_cf-custom-hostname.www.rupkotha.com');
    expect(records[2].name).toBe('_acme-challenge.www.rupkotha.com');
    expect(added.instructions.steps.length).toBeGreaterThan(1);
    expect(res.body.cname_target).toBe('customers.localhost');
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: tenant.consumer.id, action: 'domain.added' },
      }),
    ).toBe(1);
    expect(cf.state.has('www.rupkotha.com')).toBe(true);
  });

  it('[BE-DOM-101] {StoreDomainSyncService.pollDue} (happy-path) the poller moves an address Waiting -> Checking -> Live, then it becomes the main address and the free one redirects to it', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });
    const free = host(tenant);
    // before it is Live a custom host does not answer at all
    expect((await resolve('www.rupkotha.com')).status).toBe(404);
    await poll(1);
    expect((await rowOf('www.rupkotha.com')).status).toBe('WAITING_DNS');
    await poll(1, 61_000);
    expect((await rowOf('www.rupkotha.com')).status).toBe('CHECKING');
    await poll(1, 122_000);
    const live = await rowOf('www.rupkotha.com');
    expect(live).toMatchObject({ status: 'LIVE', is_primary: true });
    expect(live.went_live_at).not.toBeNull();
    const onCustom = await resolve('www.rupkotha.com');
    expect(onCustom.status).toBe(200);
    expect(onCustom.body).toMatchObject({
      host: 'www.rupkotha.com',
      primary_host: 'www.rupkotha.com',
      is_primary_host: true,
    });
    const onFree = await resolve(free);
    expect(onFree.body).toMatchObject({
      primary_host: 'www.rupkotha.com',
      is_primary_host: false,
    });
    expect((await rowOf(free)).is_primary).toBe(false);
  });

  it('[BE-DOM-112] {StoreDomainSyncService.pollDue} {StoreDomainsService.list} (happy-path) the three records stay on the screen while the address goes Waiting -> Checking, even after Cloudflare stops sending the ownership record, and go away once it is Live', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });
    const shown = async () => {
      const res = await s.get('/consumer/store/domains');
      const row = res.body.domains.find(
        (d: { kind: string }) => d.kind === 'CUSTOM',
      );
      return {
        status: row.status,
        records: row.instructions?.records?.map(
          (r: { type: string; name: string }) => `${r.type} ${r.name}`,
        ),
      };
    };
    const all = [
      'CNAME www.rupkotha.com',
      'TXT _cf-custom-hostname.www.rupkotha.com',
      'TXT _acme-challenge.www.rupkotha.com',
    ];
    expect(await shown()).toEqual({ status: 'WAITING_DNS', records: all });
    await poll(1);
    expect(await shown()).toEqual({ status: 'WAITING_DNS', records: all });
    // Cloudflare has accepted the CNAME: its answer no longer carries the ownership record
    await poll(1, 61_000);
    expect(await shown()).toEqual({ status: 'CHECKING', records: all });
    await poll(1, 122_000);
    expect(await shown()).toEqual({ status: 'LIVE', records: undefined });
  });

  it('[BE-DOM-113] {StoreDomainsService.add} (failure) when the second read at Cloudflare fails right after the create, the address is still added with the ownership record, and the next poll brings the certificate record', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    cf.state.failNextGet = new CloudflareError('busy', 'rate_limit', true);
    const res = await s.post('/consumer/store/domains', {
      hostname: 'www.rupkotha.com',
    });
    expect(res.status).toBe(201);
    const rows = () =>
      s
        .get('/consumer/store/domains')
        .then(
          (r) =>
            r.body.domains.find((d: { kind: string }) => d.kind === 'CUSTOM')
              .instructions.records as { type: string; name: string }[],
        );
    expect((await rows()).map((r) => r.name)).toEqual([
      'www.rupkotha.com',
      '_cf-custom-hostname.www.rupkotha.com',
    ]);
    await poll(1);
    expect((await rows()).map((r) => r.name)).toEqual([
      'www.rupkotha.com',
      '_cf-custom-hostname.www.rupkotha.com',
      '_acme-challenge.www.rupkotha.com',
    ]);
  });

  it('[BE-DOM-102] {StoreDomainsService.add} (failure) a plan without custom domains, a plan limit and a missing permission refuse; so does a plan that lost the feature later', async () => {
    const noFeature = await shop({ domains: false });
    const refused = await (
      await staff(noFeature)
    ).post('/consumer/store/domains', { hostname: 'www.a-shop.com' });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/custom domains/);

    const limited = await shop({ limit: 1 });
    const s = await staff(limited);
    expect(
      (await s.post('/consumer/store/domains', { hostname: 'www.one.com' }))
        .status,
    ).toBe(201);
    const second = await s.post('/consumer/store/domains', {
      hostname: 'www.two.com',
    });
    expect(second.status).toBe(403);
    expect(second.body.message).toMatch(/allows one custom domain/);

    const viewOnly = await (
      await staff(limited, ['online_store.view'])
    ).post('/consumer/store/domains', { hostname: 'www.three.com' });
    expect(viewOnly.status).toBe(403);
    const nobody = await (
      await staff(limited, ['sales'])
    ).get('/consumer/store/domains');
    expect(nobody.status).toBe(403);
  });

  it('[BE-DOM-103] {StoreDomainsService.add} (failure) names that are not a shop address, our own names, one shop per host and the hourly limit are refused', async () => {
    const a = await shop();
    const b = await shop();
    const s = await staff(a);
    const bad: [string, RegExp][] = [
      ['localhost', /cannot be used|does not look/],
      ['192.168.0.1', /IP address|does not look/],
      ['shop.posbuzz.xyz', /belongs to PosBuzz/],
      ['foo.localhost', /cannot be used/],
      ['*.rupkotha.com', /wildcard/],
      ['www.rupkotha.com/shop', /only the address/],
      ['customers.localhost', /belongs to PosBuzz|cannot be used/],
      ['', /Type your website address/],
    ];
    for (const [hostname, message] of bad) {
      const res = await s.post('/consumer/store/domains', { hostname });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(message);
    }
    expect(cf.state.size).toBe(0);
    await s.post('/consumer/store/domains', { hostname: 'www.taken.com' });
    const clash = await (
      await staff(b)
    ).post('/consumer/store/domains', {
      hostname: 'WWW.TAKEN.COM',
    });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/already connected/);
    // five adds in an hour (even removed ones) then 429
    const c = await shop();
    const sc = await staff(c);
    for (let i = 0; i < 5; i += 1) {
      const added = await sc.post('/consumer/store/domains', {
        hostname: `www.shop${i}.com`,
      });
      expect(added.status).toBe(201);
      await sc.delete(`/consumer/store/domains/${added.body.added_id}`);
    }
    const sixth = await sc.post('/consumer/store/domains', {
      hostname: 'www.shop6.com',
    });
    expect(sixth.status).toBe(429);
  });

  it('[BE-DOM-104] {StoreDomainsService.remove} (happy-path) removing the main address deletes it at Cloudflare and the free address is main again; the free address cannot be removed', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });
    await poll(3, 0, 61_000);
    const live = await rowOf('www.rupkotha.com');
    expect(live.is_primary).toBe(true);
    const res = await s.delete(`/consumer/store/domains/${live.id}`);
    expect(res.status).toBe(200);
    expect(cf.state.has('www.rupkotha.com')).toBe(false);
    expect((await rowOf(host(tenant))).is_primary).toBe(true);
    expect(
      await db.storeDomain.count({ where: { hostname: 'www.rupkotha.com' } }),
    ).toBe(0);
    const freeRow = await rowOf(host(tenant));
    const refused = await s.delete(`/consumer/store/domains/${freeRow.id}`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/free address/);
  });

  it('[BE-DOM-105] {StoreDomainsService.makePrimary} (happy-path) (failure) only a Live address can be made main, and the free one can be made main again', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    const added = await s.post('/consumer/store/domains', {
      hostname: 'www.rupkotha.com',
    });
    const id = added.body.added_id;
    const early = await s.put(`/consumer/store/domains/${id}/primary`, {});
    expect(early.status).toBe(400);
    expect(early.body.message).toMatch(/Live/);
    await poll(3, 0, 61_000);
    const freeRow = await rowOf(host(tenant));
    const back = await s.put(
      `/consumer/store/domains/${freeRow.id}/primary`,
      {},
    );
    expect(back.status).toBe(200);
    expect((await rowOf(host(tenant))).is_primary).toBe(true);
    expect((await rowOf('www.rupkotha.com')).is_primary).toBe(false);
    expect((await resolve('www.rupkotha.com')).body).toMatchObject({
      primary_host: host(tenant),
      is_primary_host: false,
    });
    await s.put(`/consumer/store/domains/${id}/primary`, {});
    expect((await rowOf('www.rupkotha.com')).is_primary).toBe(true);
  });

  it('[BE-DOM-106] {StoreDomainSyncService.check} (failure) a refused address, a certificate that timed out and DNS never found after 7 days each Need attention with a reason; a Cloudflare outage changes nothing', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'blocked-shop.com' });
    await s.post('/consumer/store/domains', { hostname: 'timeout-shop.com' });
    await s.post('/consumer/store/domains', { hostname: 'pending-shop.com' });
    await poll(4, 0, 61_000);
    const blocked = await rowOf('blocked-shop.com');
    expect(blocked.status).toBe('NEEDS_ATTENTION');
    expect(blocked.failure_reason).toMatch(/cannot be used/);
    const timeout = await rowOf('timeout-shop.com');
    expect(timeout.status).toBe('NEEDS_ATTENTION');
    expect(timeout.failure_reason).toMatch(/certificate/);
    expect((await rowOf('pending-shop.com')).status).toBe('WAITING_DNS');
    // a hiccup at Cloudflare leaves the state alone
    cf.state.failNext = new (
      await import('../../src/store/domains/cloudflare-hostnames')
    ).CloudflareError('down', 'unavailable', true);
    const before = (await rowOf('pending-shop.com')).status;
    await sync.check(await rowOf('pending-shop.com'), new Date());
    expect((await rowOf('pending-shop.com')).status).toBe(before);
    // after seven days of silence
    await db.storeDomain.update({
      where: { hostname: 'pending-shop.com' },
      data: {
        created_at: new Date(Date.now() - WAITING_GIVE_UP_MS - 3600_000),
      },
    });
    await sync.check(await rowOf('pending-shop.com'), new Date());
    const gaveUp = await rowOf('pending-shop.com');
    expect(gaveUp.status).toBe('NEEDS_ATTENTION');
    expect(gaveUp.failure_reason).toMatch(/7 days/);
    const view = await s.get('/consumer/store/domains');
    const shown = view.body.domains.find(
      (d: { hostname: string }) => d.hostname === 'pending-shop.com',
    );
    expect(shown.status_text).toBe('Needs attention');
    expect(shown.reason).toMatch(/7 days/);
  });

  it('[BE-DOM-107] {StoreDomainSyncService.pollDue} (happy-path) an address that never went Live is let go after two weeks of needing attention, freeing the name; a Live one is kept', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'blocked-shop.com' });
    await s.post('/consumer/store/domains', { hostname: 'www.good.com' });
    await poll(4, 0, 61_000);
    const old = new Date(Date.now() - CLAIM_EXPIRES_MS - 3600_000);
    await db.storeDomain.updateMany({
      where: { hostname: { in: ['blocked-shop.com', 'www.good.com'] } },
      data: { created_at: old, last_checked_at: old },
    });
    const result = await sync.pollDue(new Date());
    expect(result.released).toBe(1);
    expect(
      await db.storeDomain.count({ where: { hostname: 'blocked-shop.com' } }),
    ).toBe(0);
    expect(cf.state.has('blocked-shop.com')).toBe(false);
    expect((await rowOf('www.good.com')).status).toBe('LIVE');
    const other = await shop();
    const again = await (
      await staff(other)
    ).post('/consumer/store/domains', {
      hostname: 'blocked-shop.com',
    });
    expect(again.status).toBe(201);
  });

  it('[BE-DOM-108] {StoreDomainsService.recheck} (failure) (cross-tenant) another shop cannot check, make main or remove my address', async () => {
    const mine = await shop();
    const theirs = await shop();
    const added = await (
      await staff(mine)
    ).post('/consumer/store/domains', {
      hostname: 'www.mine.com',
    });
    const id = added.body.added_id;
    const intruder = await staff(theirs);
    expect(
      (await intruder.post(`/consumer/store/domains/${id}/check`, {})).status,
    ).toBe(404);
    expect(
      (await intruder.put(`/consumer/store/domains/${id}/primary`, {})).status,
    ).toBe(404);
    expect(
      (await intruder.delete(`/consumer/store/domains/${id}`)).status,
    ).toBe(404);
    expect(
      (await intruder.get('/consumer/store/domains')).body.domains.map(
        (d: { hostname: string }) => d.hostname,
      ),
    ).not.toContain('www.mine.com');
    expect(cf.state.has('www.mine.com')).toBe(true);
  });

  it('[BE-DOM-109] {StoreDomainsService.adminSuspend} {StoreDomainsService.adminList} {StoreDomainsService.adminResume} (happy-path) a super-admin switches an address off: it stops answering, the free address is main, the shop sees why; resuming brings it back; permissions are checked', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });
    await poll(3, 0, 61_000);
    const row = await rowOf('www.rupkotha.com');
    const reader = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    const full = await createAdmin(db);
    const list = await api(app).asAdmin(reader).get('/admin/store/domains');
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({
      hostname: 'www.rupkotha.com',
      status: 'LIVE',
      shop: { id: tenant.consumer.id },
    });
    const denied = await api(app)
      .asAdmin(reader)
      .post(`/admin/store/domains/${row.id}/suspend`, { note: 'abuse' });
    expect(denied.status).toBe(403);
    const ok = await api(app)
      .asAdmin(full)
      .post(`/admin/store/domains/${row.id}/suspend`, {
        note: 'Phishing report',
      });
    expect(ok.status).toBe(201);
    expect((await resolve('www.rupkotha.com')).status).toBe(404);
    expect((await resolve(host(tenant))).body.primary_host).toBe(host(tenant));
    const shown = (await s.get('/consumer/store/domains')).body.domains.find(
      (d: { hostname: string }) => d.hostname === 'www.rupkotha.com',
    );
    expect(shown).toMatchObject({
      suspended: true,
      status_text: 'Needs attention',
    });
    expect(shown.reason).toMatch(/switched off by PosBuzz/);
    const primary = await s.put(
      `/consumer/store/domains/${row.id}/primary`,
      {},
    );
    expect(primary.status).toBe(400);
    const filtered = await api(app)
      .asAdmin(reader)
      .get('/admin/store/domains?status=SUSPENDED');
    expect(filtered.body.total).toBe(1);
    await api(app)
      .asAdmin(full)
      .post(`/admin/store/domains/${row.id}/resume`, {});
    expect((await resolve('www.rupkotha.com')).status).toBe(200);
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: tenant.consumer.id, action: 'domain.suspended' },
      }),
    ).toBe(1);
  });

  it('[BE-DOM-110] {StorePublicService.resolve} (failure) a shop that loses custom domains sends visitors to the free address, and the address works again when the feature returns', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });
    await poll(3, 0, 61_000);
    await db.planFeature.deleteMany({
      where: {
        feature_key: 'online_store.custom_domains',
        plan: { consumers: { some: { id: tenant.consumer.id } } },
      },
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
    const onCustom = await resolve('www.rupkotha.com');
    expect(onCustom.body).toMatchObject({
      primary_host: host(tenant),
      is_primary_host: false,
    });
    expect((await resolve(host(tenant))).body.is_primary_host).toBe(true);
    const make = await s.put(
      `/consumer/store/domains/${(await rowOf('www.rupkotha.com')).id}/primary`,
      {},
    );
    expect(make.status).toBe(403);
  });

  it('[BE-DOM-125] {StorePublicService.isKnownCustomHost} (happy-path) (failure) the web server is told "yes" (204, empty) only for a Live custom address that is not switched off, and the same 404 for everything else', async () => {
    const tenant = await shop();
    const s = await staff(tenant);
    const known = (h?: string) =>
      request(app.getHttpServer())
        .get(
          `/api/v1/public/store-host/known${h === undefined ? '' : `?host=${h}`}`,
        )
        .set('Host', 'localhost');
    await s.post('/consumer/store/domains', { hostname: 'www.rupkotha.com' });

    // Added but not Live yet: nobody serves it
    expect((await known('www.rupkotha.com')).status).toBe(404);
    await poll(3, 0, 61_000);
    expect((await rowOf('www.rupkotha.com')).status).toBe('LIVE');

    const yes = await known('www.rupkotha.com');
    expect(yes.status).toBe(204);
    expect(yes.text).toBe('');
    // Spelled the way a browser and nginx send it
    expect((await known('WWW.Rupkotha.COM:443')).status).toBe(204);
    expect((await known('www.rupkotha.com.')).status).toBe(204);

    // Not ours, not a hostname, nothing asked, and the free address (it has its own server block)
    for (const h of [
      'other.rupkotha.com',
      host(tenant),
      '195.35.45.101',
      'a/b',
      '',
    ]) {
      expect((await known(h)).status).toBe(404);
    }
    expect((await known()).status).toBe(404);

    // Switched off by a super-admin: it stops answering, and answers again when resumed
    await db.storeDomain.update({
      where: { hostname: 'www.rupkotha.com' },
      data: { suspended_at: new Date(), is_primary: false },
    });
    expect((await known('www.rupkotha.com')).status).toBe(404);
    await db.storeDomain.update({
      where: { hostname: 'www.rupkotha.com' },
      data: { suspended_at: null },
    });
    expect((await known('www.rupkotha.com')).status).toBe(204);

    // The shop was deleted
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { deleted_at: new Date() },
    });
    expect((await known('www.rupkotha.com')).status).toBe(404);
  });

  it('[BE-DOM-111] {StoreDomainsService.list} {StoreDomainsService.add} {StoreDomainsService.makePrimary} {StoreDomainsService.remove} (cross-tenant) a shop sees and changes only its own addresses', async () => {
    const mine = await shop();
    const other = await shop();
    const a = await staff(mine);
    const b = await staff(other);
    const added = await a.post('/consumer/store/domains', {
      hostname: 'www.mine.com',
    });
    const id = added.body.added_id;
    const theirs = await b.get('/consumer/store/domains');
    expect(
      theirs.body.domains.map((d: { hostname: string }) => d.hostname),
    ).toEqual([host(other)]);
    const grab = await b.post('/consumer/store/domains', {
      hostname: 'www.mine.com',
    });
    expect(grab.status).toBe(409);
    expect(
      (await b.put(`/consumer/store/domains/${id}/primary`, {})).status,
    ).toBe(404);
    expect((await b.delete(`/consumer/store/domains/${id}`)).status).toBe(404);
    expect((await rowOf('www.mine.com')).consumer_id).toBe(mine.consumer.id);
  });

  it('[BE-DOM-123] {StoreSeoService.get} {StoreSeoService.update} {StoreSeoService.createPreview} {StoreSeoService.revokePreview} (cross-tenant) (happy-path) one shop’s settings and preview link never touch another’s', async () => {
    const mine = await shop();
    const other = await shop();
    const perms = [
      'online_store.view',
      'online_store.seo',
      'online_store.storefront.edit',
    ];
    const a = await staff(mine, perms);
    const b = await staff(other, perms);
    await a.patch('/consumer/store/seo', {
      allow_search_engines: false,
      search_console_token: 'abcDEF123_-xyzABC456',
    });
    const made = await a.post('/consumer/store/preview-link', {});
    expect((await b.get('/consumer/store/seo')).body).toMatchObject({
      allow_search_engines: true,
      search_console_token: null,
      has_preview_link: false,
      site_host: host(other),
    });
    // the token of one shop opens nothing on another's address
    await store.publish(other.consumer.id);
    expect(
      (await resolve(host(other), `&preview=${made.body.token}`)).body.preview,
    ).toBe(false);
    // revoking the other shop's link leaves mine working
    expect((await b.delete('/consumer/store/preview-link')).status).toBe(200);
    expect((await a.get('/consumer/store/seo')).body.has_preview_link).toBe(
      true,
    );
  });

  it('[BE-DOM-124] {StorefrontRevalidateService.trigger} (cross-tenant) after a change the storefront is told about that shop’s addresses only', async () => {
    const mine = await shop();
    await shop();
    const told: string[] = [];
    const revalidate = new StorefrontRevalidateService(
      db as never,
      {
        storefrontInternalUrl: 'http://storefront.internal',
        storeInternalSecret: secret,
      } as never,
    );
    const realFetch = global.fetch;
    global.fetch = (_: unknown, init?: RequestInit) => {
      told.push((init?.headers as Record<string, string>)['x-store-host']);
      return Promise.resolve(new Response('{}'));
    };
    try {
      await revalidate.trigger(mine.consumer.id);
    } finally {
      global.fetch = realFetch;
    }
    expect(told).toEqual([host(mine)]);
  });

  it('[BE-DOM-120] {StoreSeoService.update} (happy-path) (failure) the SEO & Google settings are saved, validated and need the SEO permission', async () => {
    const tenant = await shop();
    const editor = await staff(tenant, [
      'online_store.view',
      'online_store.seo',
    ]);
    const initial = await editor.get('/consumer/store/seo');
    expect(initial.body).toMatchObject({
      allow_search_engines: true,
      search_console_token: null,
      local_business_markup: false,
      has_preview_link: false,
    });
    const saved = await editor.patch('/consumer/store/seo', {
      allow_search_engines: false,
      search_console_token: 'abcDEF123_-xyzABC456',
      local_business_markup: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      allow_search_engines: false,
      search_console_token: 'abcDEF123_-xyzABC456',
      local_business_markup: true,
    });
    const bad = await editor.patch('/consumer/store/seo', {
      search_console_token: '<meta name="x" content="y">',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe(
      'Paste only the long code from the tag (the part inside content="…"), without quotes or spaces.',
    );
    const cleared = await editor.patch('/consumer/store/seo', {
      search_console_token: null,
    });
    expect(cleared.body.search_console_token).toBeNull();
    const noSeo = await (
      await staff(tenant)
    ).patch('/consumer/store/seo', {
      allow_search_engines: true,
    });
    expect(noSeo.status).toBe(403);
  });

  it('[BE-DOM-121] {StorePublicService.resolve} (happy-path) the site tells the storefront whether Google may index it, the Search Console code, and the business details only when allowed', async () => {
    const tenant = await shop();
    const h = host(tenant);
    await store.publish(tenant.consumer.id);
    const on = await resolve(h);
    expect(on.body.seo).toEqual({
      indexable: true,
      search_console_token: null,
      local_business: false,
    });
    const editor = await staff(tenant, [
      'online_store.view',
      'online_store.seo',
    ]);
    await editor.patch('/consumer/store/seo', {
      search_console_token: 'abcDEF123_-xyzABC456',
      local_business_markup: true,
    });
    expect((await resolve(h)).body.seo).toEqual({
      indexable: true,
      search_console_token: 'abcDEF123_-xyzABC456',
      local_business: true,
    });
    await db.consumer.update({
      where: { id: tenant.consumer.id },
      data: { phone: '01711000000', address: '12 Road, Dhaka' },
    });
    const config = await request(app.getHttpServer())
      .get('/api/v1/public/store/config')
      .set('Host', 'localhost')
      .set(sign(h));
    expect(config.body.business).toEqual({
      phone: '01711000000',
      address: '12 Road, Dhaka',
    });
    await editor.patch('/consumer/store/seo', {
      allow_search_engines: false,
      local_business_markup: false,
    });
    expect((await resolve(h)).body.seo.indexable).toBe(false);
    const hidden = await request(app.getHttpServer())
      .get('/api/v1/public/store/config')
      .set('Host', 'localhost')
      .set(sign(h));
    expect(hidden.body.business).toBeNull();
  });

  it('[BE-DOM-122] {StoreSeoService.createPreview} (happy-path) (failure) a preview link shows the draft once, only with the right token, is never indexable or cacheable, and can be revoked', async () => {
    const tenant = await shop();
    const h = host(tenant);
    await store.publish(tenant.consumer.id);
    const editor = await staff(tenant, [
      'online_store.view',
      'online_store.storefront.edit',
    ]);
    await db.storefrontVersion.updateMany({
      where: { consumer_id: tenant.consumer.id, status: 'DRAFT' },
      data: {
        data: {
          ...(await draftData(tenant)),
          about: { title: 'Draft', body: 'Unpublished words' },
        },
      },
    });
    const made = await editor.post('/consumer/store/preview-link', {});
    expect(made.status).toBe(201);
    const { token } = made.body;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // only the hash is stored
    const row = await db.store.findUniqueOrThrow({
      where: { consumer_id: tenant.consumer.id },
    });
    expect(row.preview_token_hash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
    const seen = await resolve(h, `&preview=${token}`);
    expect(seen.body.preview).toBe(true);
    expect(seen.body.seo.indexable).toBe(false);
    expect(seen.body.published_version.data.about.body).toBe(
      'Unpublished words',
    );
    expect(seen.headers['cache-control']).toBe('no-store');
    const wrong = await resolve(h, `&preview=${'a'.repeat(43)}`);
    expect(wrong.body.preview).toBe(false);
    expect(wrong.body.published_version.data.about.body).not.toBe(
      'Unpublished words',
    );
    expect((await resolve(h, '&preview=short')).body.preview).toBe(false);
    // a second link replaces the first
    const second = await editor.post('/consumer/store/preview-link', {});
    expect((await resolve(h, `&preview=${token}`)).body.preview).toBe(false);
    expect(
      (await resolve(h, `&preview=${second.body.token}`)).body.preview,
    ).toBe(true);
    await editor.delete('/consumer/store/preview-link');
    expect(
      (await resolve(h, `&preview=${second.body.token}`)).body.preview,
    ).toBe(false);
    const viewOnly = await (
      await staff(tenant, ['online_store.view'])
    ).post('/consumer/store/preview-link', {});
    expect(viewOnly.status).toBe(403);
  });

  async function draftData(tenant: Tenant) {
    const draft = await db.storefrontVersion.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id, status: 'DRAFT' },
    });
    return draft.data as Record<string, unknown>;
  }
});
