import { createHash } from 'node:crypto';
import { test, expect } from '../support/fixtures';
import { StackApi, login } from '../support/api';
import { ADMIN, API, CONSUMER } from '../support/env';
import type { Page, Route } from '@playwright/test';

// Online Store step 1: per-shop feature overrides in the admin app and signed Cloudinary uploads in the consumer app.
// The Cloudinary API is mocked in the browser (no real account); the shop's backend signature endpoint is the real one.

const STAMP = Date.now();
const PASSWORD = 'PosBuzz!234';
const API_SECRET = 'e2e-not-for-prod'; // CLOUDINARY_API_SECRET in e2e/.env.e2e
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

type Cloudinary = { posts: Record<string, string>[]; refuse: { message: string } | null };

/** Answers api.cloudinary.com and res.cloudinary.com in the browser and records every upload's form fields. */
async function mockCloudinary(page: Page): Promise<Cloudinary> {
  const mock: Cloudinary = { posts: [], refuse: null };
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://res.cloudinary.com/**', (route: Route) => route.fulfill({ status: 200, contentType: 'image/png', headers: cors, body: PNG }));
  await page.route('https://api.cloudinary.com/**', async (route: Route) => {
    const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
    const fields: Record<string, string> = {};
    for (const match of body.matchAll(/name="([^"]+)"(?:; filename="([^"]*)")?\r\n(?:[^\r\n]+\r\n)*?\r\n([\s\S]*?)\r\n--/g)) {
      fields[match[1]] = match[2] === undefined ? match[3] : `[file ${match[2]}]`;
    }
    fields.url = route.request().url();
    mock.posts.push(fields);
    if (mock.refuse) return route.fulfill({ status: 400, contentType: 'application/json', headers: cors, body: JSON.stringify({ error: mock.refuse }) });
    const id = `${fields.folder}/e2e-${mock.posts.length}`;
    return route.fulfill({
      status: 200, contentType: 'application/json', headers: cors,
      body: JSON.stringify({ secure_url: `https://res.cloudinary.com/e2e/image/upload/v1/${id}.png`, url: `http://res.cloudinary.com/e2e/image/upload/v1/${id}.png`, public_id: id }),
    });
  });
  return mock;
}

const expectedSignature = (fields: Record<string, string>) =>
  createHash('sha1').update(`allowed_formats=${fields.allowed_formats}&folder=${fields.folder}&timestamp=${fields.timestamp}${API_SECRET}`).digest('hex');

/** Super-admin helper: a role with exactly these permission actions and a user on it. Returns a cleanup function. */
async function adminUserWith(adminApi: StackApi, actions: string[], tag: string) {
  const permissions = await adminApi.get('/admin/users/permissions');
  const ids = (Array.isArray(permissions) ? permissions : permissions.data).filter((p: any) => actions.includes(p.action)).map((p: any) => p.id);
  expect(ids).toHaveLength(actions.length);
  const role = await adminApi.post('/admin/users/roles', { name: `e2e-${tag}-${STAMP}`, permission_ids: ids });
  const email = `e2e-${tag}-${STAMP}@example.com`;
  const user = await adminApi.post('/admin/users', { email, name: `E2E ${tag}`, password: PASSWORD, role_id: role.id });
  return { email, password: PASSWORD, cleanup: async () => { await adminApi.delete(`/admin/users/${user.id}`); await adminApi.delete(`/admin/users/roles/${role.id}`); } };
}

/** Tenant helper: a role with exactly these permission actions and a user on it. Returns a cleanup function. */
async function tenantUserWith(api: StackApi, actions: string[], tag: string) {
  const listing = await api.get('/consumer/users/plan-permissions');
  const permissions: any[] = Array.isArray(listing) ? listing : listing.data;
  const idsFor = (wanted: string[]) => permissions.filter((p) => wanted.includes(p.action)).map((p) => p.value);
  const ids = idsFor(actions);
  expect(ids).toHaveLength(actions.length);
  const role = await api.post('/consumer/users/roles', { name: `e2e-${tag}-${STAMP}`, permission_ids: ids });
  const branches = await api.get('/consumer/branches');
  const email = `e2e-${tag}-${STAMP}@example.com`;
  const user = await api.post('/consumer/users', { email, name: `E2E ${tag}`, password: PASSWORD, role_id: role.id, branch_ids: [branches[0].id] });
  return {
    email, password: PASSWORD, role,
    setPermissions: (next: string[]) => api.patch(`/consumer/users/roles/${role.id}`, { permission_ids: idsFor(next) }),
    cleanup: async () => { await api.delete(`/consumer/users/${user.id}`); await api.delete(`/consumer/users/roles/${role.id}`); },
  };
}

async function rawSignature(page: Page, purpose: string) {
  const headers = { Origin: CONSUMER };
  const csrf = await (await page.request.get(`${API}/auth/csrf-token`, { headers })).json();
  const response = await page.request.post(`${API}/consumer/uploads/signature`, { headers: { ...headers, 'X-CSRF-TOKEN': csrf.csrfToken }, data: { purpose } });
  return { status: response.status(), body: await response.json() };
}

async function tenantOf(adminApi: StackApi) {
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  return (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
}

/** The seeded shop starts and ends every test with no overrides, so tests do not depend on each other or on a failed run. */
async function clearOverrides(adminApi: StackApi) {
  const tenant = await tenantOf(adminApi);
  const { overrides } = await adminApi.get(`/admin/consumers/${tenant.id}/feature-overrides`);
  for (const override of overrides) await adminApi.delete(`/admin/consumers/${tenant.id}/feature-overrides/${override.feature_key}`);
}

const featureRow = (page: Page, key: string) => page.getByTestId(`feature-${key}`);

async function openFeatures(page: Page) {
  await page.goto(`${ADMIN}/consumers`);
  const row = page.getByRole('row').filter({ hasText: 'consumer1' });
  await row.getByRole('button', { name: /Features/ }).click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('Features: Possbuzz')).toBeVisible();
  return drawer;
}

test('[E2E-J15] a super-admin adds, edits and removes a feature override and the effective value follows', async ({ adminPage: page, adminApi, db }) => {
  await clearOverrides(adminApi);
  try {
  const drawer = await openFeatures(page);
  const products = featureRow(page, 'online_store.products');
  await expect(products).toContainText('On now, unlimited');
  await expect(products).toContainText('Override: None');

  // add: a limit of 5, a reason and an expiry
  await products.getByRole('button', { name: 'Add override' }).click();
  const modal = page.locator('.ant-modal-content');
  await expect(modal.getByText('Add override: Online Store products')).toBeVisible();
  await modal.getByLabel('Products (blank = unlimited)').fill('5');
  await modal.getByLabel('Reason').fill(`E2E trial ${STAMP}`);
  const expiry = modal.getByPlaceholder('Select date');
  await expiry.fill('2030-01-15 10:30');
  await expiry.press('Enter');
  await modal.getByText('Add override: Online Store products').click();
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(products).toContainText('On now, limit 5 (from override)');
  await expect(products).toContainText(`E2E trial ${STAMP}`);
  await expect(products).toContainText('Plan: Included, unlimited');
  await expect(products).toContainText('By ');
  const [saved] = await db.rows(`SELECT o.enabled, o.limit_value, o.expires_at, o.reason FROM consumer_feature_overrides o JOIN consumers c ON c.id=o.consumer_id WHERE c.subdomain='consumer1' AND o.feature_key='online_store.products'`);
  expect(saved).toMatchObject({ enabled: true, limit_value: 5, reason: `E2E trial ${STAMP}` });
  expect(new Date(saved.expires_at).getUTCFullYear()).toBe(2030);

  // edit: a different limit, no expiry
  await products.getByRole('button', { name: 'Edit override' }).click();
  await expect(modal.getByText('Edit override: Online Store products')).toBeVisible();
  await modal.getByLabel('Products (blank = unlimited)').fill('12');
  await modal.getByLabel('Reason').fill(`E2E extended ${STAMP}`);
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(products).toContainText('On now, limit 12 (from override)');
  await expect(products).toContainText(`E2E extended ${STAMP}`);

  // take a feature away: an override switched off beats the plan
  const campaigns = featureRow(page, 'campaigns');
  await expect(campaigns).toContainText('On now');
  await campaigns.getByRole('button', { name: 'Add override' }).click();
  await modal.getByRole('switch').click();
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(campaigns).toContainText('Off now');
  await expect(campaigns).toContainText('Plan: Included');

  // the drawer matches what the server computes for the shop
  const tenant = await tenantOf(adminApi);
  const listing = await adminApi.get(`/admin/consumers/${tenant.id}/feature-overrides`);
  expect(listing.effective.find((f: any) => f.key === 'online_store.products')).toMatchObject({ limit: 12, source: 'override' });
  expect(listing.effective.find((f: any) => f.key === 'campaigns')).toBeUndefined();

  // remove both: the plan decides again
  await products.getByRole('button', { name: 'Remove override' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Remove' }).click();
  await expect(products).toContainText('On now, unlimited');
  await expect(products).toContainText('Override: None');
  await campaigns.getByRole('button', { name: 'Remove override' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Remove' }).click();
  await expect(campaigns).toContainText('On now');
  await expect(campaigns).toContainText('Override: None');
  expect(await db.rows(`SELECT 1 FROM consumer_feature_overrides o JOIN consumers c ON c.id=o.consumer_id WHERE c.subdomain='consumer1'`)).toHaveLength(0);
  await drawer.getByRole('button', { name: 'Close' }).click();
  } finally {
    await clearOverrides(adminApi);
  }
});

test('[E2E-J16] a user who may only view consumers sees the Features drawer read-only', async ({ adminApi, browser }) => {
  const viewer = await adminUserWith(adminApi, ['show_consumers'], 'viewer');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await login(page, true, viewer);
    const drawer = await openFeatures(page);
    await expect(featureRow(page, 'online_store')).toContainText('On now');
    await expect(drawer.getByRole('button', { name: /override/i })).toHaveCount(0);
    // the server refuses the write too
    const csrf = await (await page.request.get(`${API}/auth/csrf-token`, { headers: { Origin: ADMIN } })).json();
    const write = await page.request.put(`${API}/admin/consumers/1/feature-overrides/campaigns`, { headers: { Origin: ADMIN, 'X-CSRF-TOKEN': csrf.csrfToken }, data: { enabled: false } });
    expect(write.status()).toBe(403);
  } finally {
    await context.close();
    await viewer.cleanup();
  }
});

test('[E2E-J17] shop logo, brand logo and product image upload with a backend signature to the shop folder', async ({ consumerPage: page, db }) => {
  const cloudinary = await mockCloudinary(page);
  const signatures: string[] = [];
  // Count signatures that were granted: the app silently repeats a request once after a 403 (CSRF recovery), which is the same action
  page.on('response', (r) => { if (r.url().endsWith('/consumer/uploads/signature') && r.ok()) signatures.push(r.request().postData() ?? ''); });
  const [shop] = await db.rows(`SELECT id FROM consumers WHERE subdomain='consumer1'`);
  const folder = (purpose: string) => `consumers/${shop.id}/${purpose}`;
  const upload = async (area: ReturnType<Page['locator']>, name = 'logo.png', mimeType = 'image/png') => {
    await area.locator('input[type=file]').first().setInputFiles({ name, mimeType, buffer: PNG });
  };

  // company logo (profile page)
  await page.goto(`${CONSUMER}/profile`);
  await expect(page.getByRole('heading', { name: 'Profile' }).first()).toBeVisible();
  await upload(page.locator('.ant-form-item').filter({ hasText: 'Company Logo' }));
  await expect(page.locator('.ant-form-item').filter({ hasText: 'Company Logo' }).locator('img')).toBeVisible();
  expect(signatures.at(-1)).toContain('shop_logo');
  expect(cloudinary.posts).toHaveLength(1);

  // brand logo (brands drawer)
  await page.goto(`${CONSUMER}/brands`);
  await page.getByRole('button', { name: /Add New Brand/ }).click();
  const drawer = page.locator('.ant-drawer-content');
  await upload(drawer, 'brand.png');
  await expect(drawer.locator('img')).toBeVisible();
  expect(signatures.at(-1)).toContain('brand_logo');
  expect(cloudinary.posts).toHaveLength(2);

  // product image (add product, variant image)
  await page.goto(`${CONSUMER}/products/add`);
  await page.getByRole('tab', { name: 'Details' }).click();
  await upload(page.locator('.ant-tabs-tabpane-active'), 'product.png');
  await expect.poll(() => cloudinary.posts.length).toBe(3);
  expect(signatures.at(-1)).toContain('product_image');

  // the form fields Cloudinary received are exactly what the backend signed: shop folder, formats, timestamp, key and signature
  const [logoPost, brandPost, productPost] = cloudinary.posts;
  expect(logoPost.url).toBe('https://api.cloudinary.com/v1_1/e2e/image/upload');
  for (const [post, purposeFolder] of [[logoPost, 'brand'], [brandPost, 'brands'], [productPost, 'products']] as const) {
    expect(post.folder).toBe(folder(purposeFolder));
    expect(post.allowed_formats).toBe('jpg,jpeg,png,webp');
    expect(post.api_key).toBe('e2e');
    expect(post.signature).toBe(expectedSignature(post));
    expect(post).not.toHaveProperty('upload_preset');
    expect(Number(post.timestamp)).toBeGreaterThan(Date.now() / 1000 - 120);
  }
});

test('[E2E-J18] an oversized or disallowed image is refused before any upload, and a Cloudinary refusal is shown', async ({ consumerPage: page }) => {
  const cloudinary = await mockCloudinary(page);
  const signatures: string[] = [];
  // Count signatures that were granted: the app silently repeats a request once after a 403 (CSRF recovery), which is the same action
  page.on('response', (r) => { if (r.url().endsWith('/consumer/uploads/signature') && r.ok()) signatures.push(r.url()); });
  await page.goto(`${CONSUMER}/profile`);
  const logo = page.locator('.ant-form-item').filter({ hasText: 'Company Logo' });
  const input = logo.locator('input[type=file]');

  await input.setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(3 * 1024 * 1024 + 1) });
  await expect(page.getByText('Image must be smaller than 3MB.')).toBeVisible();

  await input.setInputFiles({ name: 'animation.gif', mimeType: 'image/gif', buffer: PNG });
  await expect(page.getByText('You can only upload JPG, PNG or WEBP images.')).toBeVisible();
  await input.setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.getByText('You can only upload JPG, PNG or WEBP images.').first()).toBeVisible();

  // D-113: a picture over 3 MB is signed for, made smaller in the browser and only then refused (this one cannot be shrunk); a wrong
  // format never reaches the server. Nothing is ever sent to Cloudinary.
  expect(signatures).toHaveLength(1);
  expect(cloudinary.posts).toHaveLength(0);

  // exactly 3 MB is allowed
  await input.setInputFiles({ name: 'edge.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024 - PNG.length)]) });
  await expect.poll(() => cloudinary.posts.length).toBe(1);

  // Cloudinary says no: the user sees its message and no logo is kept
  cloudinary.refuse = { message: 'Invalid image file' };
  await input.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('Invalid image file')).toBeVisible();
});

test('[E2E-J19] a user without the upload permission is refused; a user with it is signed for their own purposes only', async ({ api, browser }) => {
  const productEditor = await tenantUserWith(api, ['edit_product', 'view_product'], 'editor');
  const viewer = await tenantUserWith(api, ['view_product'], 'viewonly');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await mockCloudinary(page);
    await login(page, false, viewer);
    const refused = await rawSignature(page, 'brand_logo');
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ statusCode: 403, message: 'You do not have permission to upload this kind of image.' });
    expect((await rawSignature(page, 'shop_logo')).status).toBe(403);
    expect((await rawSignature(page, 'not_a_purpose')).status).toBe(400);
    await context.clearCookies();

    await login(page, false, productEditor);
    const signed = await rawSignature(page, 'brand_logo');
    expect(signed.status).toBe(201);
    expect(signed.body.folder).toMatch(/^consumers\/\d+\/brands$/);
    expect((await rawSignature(page, 'shop_logo')).status).toBe(403); // product editors cannot change the company logo

    // permission taken away while the page is open: the upload shows the server's message
    await page.goto(`${CONSUMER}/brands`);
    await page.getByRole('button', { name: /Add New Brand/ }).click();
    await productEditor.setPermissions(['view_product']);
    const drawer = page.locator('.ant-drawer-content');
    await drawer.locator('input[type=file]').first().setInputFiles({ name: 'brand.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByText('You do not have permission to upload this kind of image.')).toBeVisible();
  } finally {
    await context.close();
    await productEditor.cleanup();
    await viewer.cleanup();
  }
});

test('[E2E-J20] when uploads are not set up the user sees the server message and nothing is sent to Cloudinary', async ({ consumerPage: page }) => {
  const cloudinary = await mockCloudinary(page);
  // The body is the real answer of the backend without the CLOUDINARY_* settings (BE-UPL-023 covers that side).
  await page.route(`${API}/consumer/uploads/signature`, (route) => route.fulfill({
    status: 503, contentType: 'application/json',
    headers: { 'access-control-allow-origin': CONSUMER, 'access-control-allow-credentials': 'true' },
    body: JSON.stringify({ message: 'Image uploads are not set up yet. Please contact PosBuzz support.', error: 'Service Unavailable', statusCode: 503 }),
  }));
  await page.goto(`${CONSUMER}/profile`);
  await page.locator('.ant-form-item').filter({ hasText: 'Company Logo' }).locator('input[type=file]').first().setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('Image uploads are not set up yet. Please contact PosBuzz support.')).toBeVisible();
  expect(cloudinary.posts).toHaveLength(0);
});
