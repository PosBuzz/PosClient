import { test, expect } from '../support/fixtures';
import { API, CONSUMER, ADMIN } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.28' };

// Online Store step 8: custom domains and SEO, against the mock Cloudflare inside the API. The shop connects its own address
// in Online Store -> Settings -> Domain, follows it to Live with "Check now", and the free address then redirects to it.
// The storefront (port 3003) is asked with the Host header, as nginx would pass it; it learns of each change at once through
// the backend's signed cache clear (STOREFRONT_INTERNAL_URL). SEO & Google settings and the preview link are read back from
// the real pages, and the super-admin switches the address off. Screenshots go to E2E_SHOTS when it is set (never into git).

const STAMP = Date.now();
const tail = String(STAMP).slice(-7);
const DOMAIN = `www.e2e-shop-${tail}.com`;
const FREE = 'consumer1.localhost';
const STOREFRONT = 'http://localhost:3003';
const CODE = `e2eVerify_${tail}`;
const SHOTS = process.env.E2E_SHOTS;

test('[E2E-J28] own web address: connect, go Live, redirect, SEO settings, preview, and the super-admin switch', async ({ consumerPage: page, adminPage: admin, api, adminApi, request, browser }) => {
  test.setTimeout(180_000);
  const visit = (host: string, path = '/') => request.get(`${STOREFRONT}${path}`, { headers: { host }, maxRedirects: 0 });
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shopId = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1').id as number;
  const settings = await api.get('/consumer/store/settings');
  if (settings.store.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  // D-143: the Enterprise plan has own addresses (the seeded shop is on it). A run that stopped half way may have left an override
  for (const o of (await adminApi.get(`/admin/consumers/${shopId}/feature-overrides`)).overrides) {
    if (o.feature_key === 'online_store.custom_domains') await adminApi.delete(`/admin/consumers/${shopId}/feature-overrides/online_store.custom_domains`);
  }
  await expect.poll(async () => (await api.get('/consumer/store/domains')).plan_allows).toBe(true);
  // The super-admin takes the feature away from this shop only (an override): no Domain tab in the POS, and the server refuses to add one
  await adminApi.put(`/admin/consumers/${shopId}/feature-overrides/online_store.custom_domains`, { enabled: false });
  await expect.poll(async () => (await api.get('/consumer/store/domains')).plan_allows).toBe(false);
  await page.goto(`${CONSUMER}/online-store/settings?tab=domain`);
  await expect(page.getByRole('tab', { name: 'Store' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Domain' })).toHaveCount(0);
  await expect(page.getByLabel('Your website address')).toHaveCount(0);
  const csrf = await (await page.request.get(`${API}/auth/csrf-token`, { headers: { Origin: CONSUMER } })).json();
  const refused = await page.request.post(`${API}/consumer/store/domains`, { headers: { Origin: CONSUMER, 'X-CSRF-TOKEN': csrf.csrfToken }, data: { hostname: DOMAIN } });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).message).toContain("Your plan doesn't include custom domains");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-domain-tab-hidden-desktop.png`, fullPage: true });
  // Taking the override away gives the shop its plan's feature back
  await adminApi.delete(`/admin/consumers/${shopId}/feature-overrides/online_store.custom_domains`);
  await expect.poll(async () => (await api.get('/consumer/store/domains')).plan_allows).toBe(true);

  // A run that stopped half way must not leave this one without room
  for (const old of (await api.get('/consumer/store/domains')).domains) {
    if (old.kind === 'CUSTOM') await api.delete(`/consumer/store/domains/${old.id}`);
  }
  await api.patch('/consumer/store/seo', { allow_search_engines: true, search_console_token: null, local_business_markup: false });
  expect((await visit(FREE)).status()).toBe(200);

  // ---- Connect the address in the POS
  await page.goto(`${CONSUMER}/online-store/settings?tab=domain`);
  await page.getByLabel('Your website address').fill(DOMAIN);
  await page.getByRole('button', { name: 'Connect' }).click();
  const card = page.getByTestId(`domain-${DOMAIN}`);
  await expect(card.getByText('Waiting for DNS')).toBeVisible();
  await expect(card.getByRole('list', { name: `DNS records for ${DOMAIN}` })).toContainText('customers.localhost');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-domain-waiting-desktop.png`, fullPage: true });
  // Not Live yet: the address does not answer
  expect((await visit(DOMAIN)).status()).toBe(404);

  // ---- The mock finds the records on the second and third look
  for (const state of ['Waiting for DNS', 'Checking', 'Live']) {
    // The first state is already on screen before the click, so wait for the answer itself
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/check') && r.request().method() === 'POST' && r.ok()),
      card.getByRole('button', { name: 'Check now' }).click(),
    ]);
    await expect(card.getByText(state, { exact: true })).toBeVisible();
  }
  await expect(card.getByText('Main address')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-domain-live-desktop.png`, fullPage: true });

  // ---- The storefront: the free address redirects (302, temporary since D-104), with path and query; the own address serves
  const moved = await visit(FREE, '/products?sort=newest');
  expect(moved.status()).toBe(302);
  expect(moved.headers()['location']).toBe(`https://${DOMAIN}/products?sort=newest`);
  const own = await visit(DOMAIN);
  expect(own.status()).toBe(200);
  expect(await own.text()).toContain(`<link rel="canonical" href="https://${DOMAIN}"`);
  expect(await (await visit(DOMAIN, '/robots.txt')).text()).toContain(`Sitemap: https://${DOMAIN}/sitemap.xml`);
  expect(await (await visit(DOMAIN, '/sitemap.xml')).text()).toContain(`<loc>https://${DOMAIN}/products</loc>`);

  // ---- SEO & Google: the verification code and the switch show on the real pages at once
  await page.goto(`${CONSUMER}/online-store/seo`);
  await page.getByLabel('Search Console verification code').fill(`<meta name="google-site-verification" content="${CODE}" />`);
  await page.getByRole('button', { name: 'Save code' }).click();
  await expect(page.getByLabel('Search Console verification code')).toHaveValue(CODE);
  await expect.poll(async () => (await visit(DOMAIN)).text()).toContain(`<meta name="google-site-verification" content="${CODE}"`);
  const find = page.getByRole('switch', { name: 'Let Google find my website' });
  await find.click();
  await expect(find).not.toBeChecked();
  await expect.poll(async () => (await visit(DOMAIN)).headers()['x-robots-tag']).toBe('noindex, nofollow');
  expect(await (await visit(DOMAIN)).text()).toContain('<meta name="robots" content="noindex, nofollow"');
  expect(await (await visit(DOMAIN, '/robots.txt')).text()).not.toContain('Sitemap');
  expect((await visit(DOMAIN, '/sitemap.xml')).status()).toBe(404);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-seo-desktop.png`, fullPage: true });
  await find.click();
  await expect(find).toBeChecked();
  await expect.poll(async () => (await visit(DOMAIN)).headers()['x-robots-tag']).toBeUndefined();

  // ---- Preview: unpublished words are seen only with the link, and leaving it forgets it
  const site = await api.get('/consumer/store/site');
  const words = `Draft words ${tail}`;
  await api.put('/consumer/store/site', { data: { ...site.data, about: { title: 'About us', body: words } }, base_revision: site.revision });
  const link = await api.post('/consumer/store/preview-link', {});
  expect(link.host).toBe(DOMAIN);
  // The real address is https; locally the preview is tried on the free address's storefront port after making it main again
  const domains = await api.get('/consumer/store/domains');
  await api.put(`/consumer/store/domains/${domains.domains.find((d: any) => d.kind === 'SUBDOMAIN').id}/primary`, {});
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const web = await shopper.newPage();
  const SHOP = `http://${FREE}:3003`;
  await expect.poll(async () => (await visit(FREE)).status()).toBe(200);
  await web.goto(`${SHOP}/about?preview=${link.token}`);
  await expect(web).toHaveURL(`${SHOP}/about`);
  await expect(web.getByText(words)).toBeVisible();
  await expect(web.getByRole('status')).toContainText('Preview');
  if (SHOTS) await web.screenshot({ path: `${SHOTS}/web-preview-desktop.png`, fullPage: true });
  const stranger = await (await browser.newContext({ extraHTTPHeaders: VISITOR_IP })).newPage();
  await stranger.goto(`${SHOP}/about`);
  await expect(stranger.getByText(words)).toHaveCount(0);
  await web.getByRole('button', { name: 'Leave preview' }).click();
  await expect(web.getByRole('status')).toHaveCount(0);
  await web.goto(`${SHOP}/about`);
  await expect(web.getByText(words)).toHaveCount(0);

  // ---- Phone width
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${CONSUMER}/online-store/settings?tab=domain`);
    await expect(card).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/pos-domain-live-phone.png`, fullPage: true });
    await page.goto(`${CONSUMER}/online-store/seo`);
    await expect(find).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/pos-seo-phone.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 720 });
    const small = await (await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: VISITOR_IP })).newPage();
    await small.goto(`${SHOP}/about?preview=${link.token}`);
    await small.screenshot({ path: `${SHOTS}/web-preview-phone.png`, fullPage: true });
  }

  // ---- The super-admin switches the address off, and on again
  await admin.goto(`${ADMIN}/domains`);
  const row = admin.getByRole('row').filter({ hasText: DOMAIN });
  await expect(row).toContainText('Live');
  await row.getByRole('button', { name: `Switch off ${DOMAIN}` }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('Note for PosBuzz staff').fill('e2e J28');
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(row).toContainText('Switched off');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/admin-domains-desktop.png`, fullPage: true });
  await expect.poll(async () => (await visit(DOMAIN)).status()).toBe(404);
  expect((await visit(FREE)).status()).toBe(200);
  await page.goto(`${CONSUMER}/online-store/settings?tab=domain`);
  await expect(card).toContainText('switched off by PosBuzz');
  if (SHOTS) {
    await admin.setViewportSize({ width: 390, height: 844 });
    await admin.screenshot({ path: `${SHOTS}/admin-domains-phone.png`, fullPage: true });
    await admin.setViewportSize({ width: 1280, height: 720 });
  }
  await row.getByRole('button', { name: `Switch on ${DOMAIN}` }).click();
  await expect.poll(async () => (await visit(DOMAIN)).status()).toBeLessThan(400);

  // ---- Removing it leaves only the free address
  await page.reload();
  await card.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('tooltip').getByRole('button', { name: 'Remove' }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await visit(DOMAIN)).status()).toBe(404);
  expect((await visit(FREE)).status()).toBe(200);
  await shopper.close();
});

// Whatever happened, the seeded shop does not keep the override: the next journeys see the plan's default (custom domains on for Enterprise)
test.afterEach(async ({ adminApi }) => {
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shop = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
  const { overrides } = await adminApi.get(`/admin/consumers/${shop.id}/feature-overrides`);
  if (overrides.some((o: { feature_key: string }) => o.feature_key === 'online_store.custom_domains')) {
    await adminApi.delete(`/admin/consumers/${shop.id}/feature-overrides/online_store.custom_domains`);
  }
});
