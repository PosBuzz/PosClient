import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// Online Store step 10: tracking and attribution. The owner connects a Meta Pixel (with a Conversions API token) and Google
// Analytics on Tracking & Attribution. A visitor arrives from an ad link, is asked for consent, accepts, and orders; the browser
// tags (stubbed: Meta's and Google's scripts never leave the machine) and the server event (the Meta mock) use the same event id and
// the order's real total, and the event is sent once. A paid-online order sends its Purchase only once the gateway confirmed the money.
// A visitor who declines loads nothing and their order carries no ad ids. Sales by campaign shows the confirmed orders under their campaign.
// Screenshots at ~1280px and ~390px go to E2E_SHOTS when set (never into git).

// The other journeys place many orders from this machine in the same minute and the API allows 10 orders a minute per visitor address,
// so this journey is its own visitor (the storefront reads the visitor's address from x-real-ip, which nginx sets in production).
const VISITOR_IP = { 'x-real-ip': '198.51.100.29' };
// the visitor who declines cookies is another person on another address (the limit is per address per minute)
const DECLINER_IP = { 'x-real-ip': '198.51.100.129' };
const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const META = 'http://localhost:3913';
const PIXEL = '424242424242424';
const TOKEN = `EAAGe2eSECRETtoken${tail}abcdefghijkl`;
const GA4 = 'G-E2ETRACK1';
const SSL = { store_id: 'teststore001', store_passwd: 'teststore001@ssl' };

test('[E2E-J29] tracking: consented purchases reach Pixel, GA4 and the Conversions API once, and Sales by campaign counts them', async ({ consumerPage: page, api, db, browser }) => {
  test.setTimeout(300_000);
  await fetch(`${META}/__mock/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });
  const category = await api.post('/consumer/categories', { name: `E2E Trk ${tail}` });
  const name = `Track Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  const variant = product.variants[0];
  await api.post('/consumer/inventory/batches', { variant_id: variant.id, branch_id: online.id, batch_number: `T-${STAMP}`, quantity: 30, cost_price: '700', regular_price: '1250', payments: [] });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });
  await api.put('/consumer/store/payments/gateways/sslcommerz/credentials', { mode: 'SANDBOX', fields: SSL });
  expect((await api.post('/consumer/store/payments/gateways/sslcommerz/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/sslcommerz', { enabled: true });

  // ---- The owner connects the tags on the Tracking & Attribution screen
  await page.goto(`${CONSUMER}/online-store/tracking?tab=connect`);
  await expect(page.getByRole('heading', { name: 'Tracking & Attribution' })).toBeVisible();
  await page.getByLabel('Pixel ID').fill(PIXEL);
  await page.getByLabel('Conversions API access token').fill(TOKEN);
  await page.getByRole('button', { name: 'Save Meta settings' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Conversions API access token')).toHaveValue('');
  const meta = page.getByRole('switch', { name: 'Meta Pixel on or off' });
  if ((await meta.getAttribute('aria-checked')) !== 'true') await meta.click();
  await page.getByLabel('Measurement ID').fill(GA4);
  const ga = page.getByRole('switch', { name: 'Google Analytics on or off' });
  if ((await ga.getAttribute('aria-checked')) !== 'true') await ga.click();
  await expect(page.getByRole('switch', { name: 'Google Analytics on or off' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Meta Pixel on or off' })).toBeChecked();
  // The token never comes back: only its end
  await expect(page.getByLabel('Conversions API access token')).toHaveAttribute('placeholder', /^••••/);
  expect(await page.content()).not.toContain(TOKEN);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/trk-connect-desktop.png`, fullPage: true, animations: 'disabled' });
  const [saved] = await db.rows("SELECT capi_token_enc FROM store_tracking_settings WHERE consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')");
  expect(saved.capi_token_enc).toMatch(/^v1\./);
  expect(saved.capi_token_enc).not.toContain(TOKEN);
  const audit = await db.rows("SELECT diff::text AS diff FROM store_audit_logs WHERE action = 'tracking.updated' AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')");
  expect(audit.map((a) => a.diff).join()).not.toContain(TOKEN);

  // ---- A visitor from an ad: the third-party scripts are stubbed, and any request to them is recorded
  const visitorContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const thirdParty: string[] = [];
  await visitorContext.route(/connect\.facebook\.net|googletagmanager\.com|google-analytics\.com|facebook\.com/, (route) => {
    thirdParty.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });
  const site = await visitorContext.newPage();
  const campaign = `eid-${tail}`;
  const landing = `${SHOP}/products?utm_source=facebook&utm_medium=paid&utm_campaign=${campaign}&fbclid=E2ECLICK`;
  // The storefront caches the shop's settings: the banner shows once it has the new ones
  await expect(async () => {
    await site.goto(landing);
    await expect(site.getByRole('region', { name: 'Cookie consent' })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  expect(thirdParty).toEqual([]); // nothing loads before the visitor answers
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/trk-banner-desktop.png` });
  await site.getByRole('button', { name: 'Accept' }).click();
  await expect(site.getByRole('region', { name: 'Cookie consent' })).toHaveCount(0);
  await expect.poll(() => thirdParty.some((u) => u.includes('fbevents.js'))).toBe(true);
  await expect.poll(() => thirdParty.some((u) => u.includes('googletagmanager.com/gtag/js'))).toBe(true);

  const addToCart = async () => {
    await site.getByRole('link', { name: new RegExp(name) }).first().click();
    await expect(site.getByRole('heading', { level: 1, name })).toBeVisible();
    await site.getByRole('button', { name: 'Add to cart' }).click();
    await site.goto(`${SHOP}/checkout`);
  };
  const fill = async (phone: string) => {
    await site.getByLabel('Name', { exact: true }).fill('Rina Akter');
    await site.getByLabel('Mobile number').fill(phone);
    await site.getByLabel('Address', { exact: true }).fill('House 5, Road 3, Zindabazar');
    await site.getByLabel(/I agree/).check();
  };
  await addToCart();
  await fill(`0175${tail}1`);
  await expect(site.getByRole('button', { name: /Place order/ })).toBeEnabled();
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'Thank you, your order is placed' })).toBeVisible();
  const orderNumber = (await site.getByText(/^W-\d+$/).first().textContent())!.trim();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/trk-placed-desktop.png`, fullPage: true });

  const [sale] = await db.rows(
    `SELECT s.id, s.total_amount, m.utm_source, m.utm_campaign, m.fbclid, m.fbp, m.consent::text AS consent, c.status, c.event_id, c.value
       FROM sales s JOIN online_order_meta m ON m.sale_id = s.id LEFT JOIN conversion_events c ON c.sale_id = s.id
      WHERE s.sale_number = $1 AND s.consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')`,
    [orderNumber],
  );
  expect(sale).toMatchObject({ utm_source: 'facebook', utm_campaign: campaign, fbclid: 'E2ECLICK' });
  expect(sale.consent).toContain('"tracking": true');
  expect(Number(sale.value)).toBe(Number(sale.total_amount));

  // The worker sends it through the outbox; Meta (the mock) gets one event with the server's total and id
  await expect.poll(async () => (await db.rows('SELECT status FROM conversion_events WHERE sale_id = $1', [sale.id]))[0]?.status, { timeout: 40_000 }).toBe('SENT');
  const received = await (await fetch(`${META}/__mock/events`)).json() as Array<{ pixelId: string; accessToken: string; events: Array<Record<string, any>> }>;
  const mine = received.filter((r) => r.events.some((e) => e.event_id === sale.event_id));
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ pixelId: PIXEL, accessToken: TOKEN });
  const event = mine[0].events[0];
  expect(event.custom_data.value).toBe(Number(sale.total_amount));
  expect(event.user_data.ph[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(event)).not.toContain(`0175${tail}1`);
  const [after] = await db.rows('SELECT client_ip, client_user_agent FROM conversion_events WHERE sale_id = $1', [sale.id]);
  expect(after).toEqual({ client_ip: null, client_user_agent: null });

  // The browser reported the same purchase with the same id (the Pixel's queue holds it: its script is a stub)
  const browserPurchase = await site.evaluate(() => ((window as any).fbq?.queue as unknown[][] | undefined)?.find((e) => e[1] === 'Purchase'));
  expect(browserPurchase?.[3]).toEqual({ eventID: sale.event_id });
  expect((browserPurchase?.[2] as { value: number }).value).toBe(Number(sale.total_amount));
  // The tracking page's address names the order: no tag runs there
  const before = thirdParty.length;
  await site.goto(`${SHOP}/track?order=${orderNumber}&phone=0175${tail}1`);
  await expect(site.getByRole('status')).toHaveText('We received your order');
  expect(await site.evaluate(() => typeof (window as any).fbq)).toBe('undefined');
  expect(thirdParty.length).toBe(before);

  // ---- Paid online: the Purchase waits for the gateway's confirmation, then goes once
  await site.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
  await expect(async () => {
    await site.reload();
    await site.getByRole('link', { name: new RegExp(name) }).first().click({ timeout: 2000 });
    await site.getByRole('button', { name: 'Add to cart' }).click({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await site.goto(`${SHOP}/checkout`);
  await expect(async () => {
    await site.reload();
    await expect(site.getByRole('radio', { name: /SSLCommerz/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  const PHONE2 = `0175${tail}2`;
  await fill(PHONE2);
  await site.getByRole('radio', { name: /SSLCommerz/ }).check();
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'SSLCommerz (mock)' })).toBeVisible();
  const [waiting] = await db.rows(
    `SELECT c.status, c.event_id, s.sale_number, s.id FROM conversion_events c JOIN sales s ON s.id = c.sale_id
      WHERE s.customer_phone = $1 AND s.consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')`,
    [PHONE2],
  );
  expect(waiting.status).toBe('WAITING');
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  // The page is server-rendered; the tags run once it has hydrated
  const paidEvents = () => site.evaluate(() => ((window as any).fbq?.queue as unknown[][] | undefined)?.filter((e) => e[1] === 'Purchase').map((e) => e[3]));
  await expect.poll(paidEvents).toEqual([{ eventID: waiting.event_id }]);
  await site.reload(); // a second look at the result changes nothing
  await expect.poll(async () => (await db.rows('SELECT status FROM conversion_events WHERE sale_id = $1', [waiting.id]))[0].status, { timeout: 40_000 }).toBe('SENT');
  const again = await (await fetch(`${META}/__mock/events`)).json() as typeof received;
  expect(again.filter((r) => r.events.some((e) => e.event_id === waiting.event_id))).toHaveLength(1);
  expect(await db.rows("SELECT 1 FROM outbox_events WHERE idempotency_key = $1", [`conversion.purchase:${waiting.id}`])).toHaveLength(1);
  // and the second look at the result page reports nothing more
  expect(await site.evaluate(() => ((window as any).fbq?.queue as unknown[][] | undefined)?.filter((e) => e[1] === 'Purchase').length ?? 0)).toBe(0);

  // ---- A visitor who declines: nothing loads, the order carries labels but no ad ids and no server event
  const decliner = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: DECLINER_IP });
  const blocked: string[] = [];
  await decliner.route(/connect\.facebook\.net|googletagmanager\.com|google-analytics\.com/, (route) => {
    blocked.push(route.request().url());
    return route.abort();
  });
  const small = await decliner.newPage();
  await small.goto(`${SHOP}/products?utm_source=google&utm_campaign=${campaign}-g&gclid=GCLICK`);
  await expect(small.getByRole('region', { name: 'Cookie consent' })).toBeVisible();
  if (SHOTS) await small.screenshot({ path: `${SHOTS}/trk-banner-phone.png` });
  await small.getByRole('button', { name: 'Decline' }).click();
  await small.getByRole('link', { name: new RegExp(name) }).first().click();
  await small.getByRole('button', { name: 'Add to cart' }).click();
  await small.goto(`${SHOP}/checkout`);
  // The form must be hydrated before it is filled and sent, or the click submits it as a plain page form
  await small.waitForLoadState('networkidle');
  await small.getByLabel('Name', { exact: true }).fill('Karim Uddin');
  await small.getByLabel('Mobile number').fill(`0175${tail}3`);
  await small.getByLabel('Address', { exact: true }).fill('House 9, Road 1, Dhanmondi');
  await small.getByLabel(/I agree/).check();
  await small.getByRole('button', { name: /Place order/ }).click();
  await expect(small.getByRole('heading', { name: 'Thank you, your order is placed' })).toBeVisible();
  expect(blocked).toEqual([]);
  const [declined] = await db.rows(
    `SELECT m.utm_campaign, m.gclid, m.fbclid, m.fbp, s.id, (SELECT count(*) FROM conversion_events c WHERE c.sale_id = s.id)::int AS events
       FROM sales s JOIN online_order_meta m ON m.sale_id = s.id WHERE s.customer_phone = $1`,
    [`0175${tail}3`],
  );
  expect(declined).toMatchObject({ utm_campaign: `${campaign}-g`, gclid: null, fbclid: null, fbp: null, events: 0 });
  await decliner.close();

  // ---- Sales by campaign: confirmed orders only, under their campaign
  const orders = await db.rows(`SELECT id, sale_number FROM sales WHERE customer_phone = ANY($1) ORDER BY id`, [[`0175${tail}1`, `0175${tail}3`]]);
  for (const o of orders) await api.patch(`/consumer/sales/online-orders/${o.id}/status`, { status: 'CONFIRMED' });
  await page.goto(`${CONSUMER}/online-store/tracking`);
  const row = page.getByRole('row').filter({ hasText: campaign }).filter({ hasText: 'facebook' });
  await expect(row).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: `${campaign}-g` })).toContainText('google');
  const total = Number(sale.total_amount).toFixed(2);
  await expect(row).toContainText(`BDT ${total}`);
  await expect(row).toContainText('BDT 550.00'); // 1250 - 700 cost... goods without delivery less batch cost
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/trk-report-desktop.png`, fullPage: true, animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${SHOTS}/trk-report-phone.png`, fullPage: true, animations: 'disabled' });
    await page.goto(`${CONSUMER}/online-store/tracking?tab=connect`);
    await page.screenshot({ path: `${SHOTS}/trk-connect-phone.png`, fullPage: true, animations: 'disabled' });
  }
  await visitorContext.close();
});
