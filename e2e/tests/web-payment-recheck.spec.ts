import pg from 'pg';
import { test, expect } from '../support/fixtures';
import { CONSUMER, stackEnv } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.31' };

// Online Store D-102: the customer's browser says "paid", the gateway says failed. The attempt stays open, the shop's pages say
// "checking" and offer no second payment, and after 24 hours without the money the POS flags the order and lets staff check again.
// The worker of this stack runs no-op processors, so the passing of time is set in the database (a separate, guarded connection:
// the `db` fixture only reads); the schedule itself is covered by the integration tests. Screenshots at ~1280px and ~390px go to E2E_SHOTS.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const SSL = { store_id: 'teststore001', store_passwd: 'teststore001@ssl' };
const SSL_MOCK = 'http://localhost:3911';

test('[E2E-J31] a payment the customer claimed and the gateway did not confirm: checking, no second payment, then flagged for staff', async ({ consumerPage: page, api, db, browser }) => {
  test.setTimeout(300_000);
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });
  const category = await api.post('/consumer/categories', { name: `E2E Recheck ${tail}` });
  const name = `Recheck Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  await api.post('/consumer/inventory/batches', { variant_id: product.variants[0].id, branch_id: online.id, batch_number: `R-${STAMP}`, quantity: 30, cost_price: '700', regular_price: '1250', payments: [] });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });
  await api.put('/consumer/store/payments/gateways/sslcommerz/credentials', { mode: 'SANDBOX', fields: SSL });
  expect((await api.post('/consumer/store/payments/gateways/sslcommerz/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/sslcommerz', { enabled: true });

  // ---- The customer orders, fails the payment on the gateway's page, and the browser then claims success
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const site = await shopper.newPage();
  const PHONE = `0175${tail}1`;
  await site.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
  await site.getByRole('link', { name: new RegExp(name) }).first().click();
  await site.getByRole('button', { name: 'Add to cart' }).click();
  await site.goto(`${SHOP}/checkout`);
  await expect(async () => {
    await site.reload();
    await expect(site.getByRole('radio', { name: /SSLCommerz/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  await site.getByLabel('Name', { exact: true }).fill('Rina Akter');
  await site.getByLabel('Mobile number').fill(PHONE);
  await site.getByLabel('Address', { exact: true }).fill('House 5, Road 3, Zindabazar');
  await site.getByLabel(/I agree/).check();
  await site.getByRole('radio', { name: /SSLCommerz/ }).check();
  await expect(site.getByRole('button', { name: /Place order/ })).toBeEnabled();
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'SSLCommerz (mock)' })).toBeVisible();
  // The customer leaves the gateway's page without paying and comes back some other way; the gateway has no payment
  const [latest] = await db.rows("SELECT a.id, a.sale_id, s.sale_number FROM payment_attempts a JOIN sales s ON s.id = a.sale_id WHERE s.customer_phone = $1 ORDER BY a.created_at DESC LIMIT 1", [PHONE]);
  const second = latest;
  const orderNumber = latest.sale_number as string;
  // Back in the browser the customer's page claims success
  await site.goto(`${SHOP}/pay/result/sslcommerz/${second.id}?status=VALID&tran_id=${second.id}`);
  await expect(site.getByRole('heading', { name: 'We are checking your payment' })).toBeVisible();
  await expect(site.getByText(/please do not pay again yet/i).first()).toBeVisible();
  await expect(site.getByRole('link', { name: 'Check again' })).toBeVisible();
  await expect(site.getByText(/Open your order to pay again/)).toHaveCount(0);
  await expect(site.getByRole('button', { name: 'Pay now' })).toHaveCount(0);
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/recheck-result-desktop.png`, fullPage: true });
  const [claimed] = await db.rows('SELECT status, return_claimed_paid_at FROM payment_attempts WHERE id = $1', [second.id]);
  expect(claimed.status).toBe('REDIRECTED');
  expect(claimed.return_claimed_paid_at).not.toBeNull();

  // ---- The tracking page and the checkout after Back say the same, and the server refuses a second start
  await site.goto(`${SHOP}/track?order=${orderNumber}&phone=${PHONE}`);
  await expect(site.getByText(/We are checking your payment\. Please do not pay again yet/)).toBeVisible();
  await expect(site.getByText('Pay for this order')).toHaveCount(0);
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/recheck-track-desktop.png`, fullPage: true });
  await site.goto(`${SHOP}/checkout`);
  await expect(site.getByText(/we are checking your payment, so please do not pay again yet/i)).toBeVisible();
  await expect(site.getByRole('link', { name: 'See your order' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/recheck-checkout-desktop.png`, fullPage: true });
  const refused = await site.request.post(`${SHOP}/api/pay/start`, { data: { order: orderNumber, phone: PHONE, gateway: 'sslcommerz' } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).message).toContain('still checking your last payment');
  // The same pages on a phone
  await site.setViewportSize({ width: 390, height: 844 });
  await site.goto(`${SHOP}/pay/result/sslcommerz/${second.id}?status=VALID&tran_id=${second.id}`);
  await expect(site.getByRole('heading', { name: 'We are checking your payment' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/recheck-result-phone.png`, fullPage: true });
  await site.goto(`${SHOP}/track?order=${orderNumber}&phone=${PHONE}`);
  await expect(site.getByText(/Please do not pay again yet/)).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/recheck-track-phone.png`, fullPage: true });

  // ---- Ten minutes later paying again is offered, the order still reads "checking"
  const writer = new pg.Client({ connectionString: stackEnv.DATABASE_URL });
  await writer.connect();
  try {
    await writer.query("UPDATE payment_attempts SET return_claimed_paid_at = now() - interval '11 minutes' WHERE id = $1", [second.id]);
    await site.goto(`${SHOP}/track?order=${orderNumber}&phone=${PHONE}`);
    await expect(site.getByText('Pay for this order')).toBeVisible();
    await expect(site.getByText('We are checking your payment').first()).toBeVisible();

    // ---- 24 hours without the money: the shop is told
    await writer.query("UPDATE payment_attempts SET status = 'EXPIRED', created_at = now() - interval '25 hours' WHERE id = $1", [second.id]);
  } finally {
    await writer.end();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${CONSUMER}/online-orders`);
  const row = page.getByRole('row').filter({ hasText: orderNumber });
  await expect(row.getByText('Payment unconfirmed, check the gateway panel')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/recheck-orders-desktop.png`, fullPage: true });
  await row.getByRole('button', { name: 'Payment' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: `Payment for ${orderNumber}` });
  await expect(dialog.getByText('Payment unconfirmed, check the gateway panel')).toBeVisible();
  await dialog.getByText(/History of checks/).first().click();
  await expect(dialog.getByText('Customer came back').first()).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/recheck-dialog-desktop.png`, fullPage: true });
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText('The gateway still does not show a payment.')).toBeVisible();
  await expect(dialog.getByText('Checked by staff').first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/recheck-dialog-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });

  // ---- The money turns up at the gateway later: its notice reaches the closed attempt and records the payment (D-102 item 5)
  const late = await fetch(`${SSL_MOCK}/__mock/complete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ tran_id: second.id, outcome: 'success' }).toString() });
  expect(late.ok).toBe(true);
  await expect(async () => {
    const [paid] = await db.rows('SELECT s.payment_status, a.status FROM sales s JOIN payment_attempts a ON a.sale_id = s.id WHERE a.id = $1', [second.id]);
    expect(paid).toMatchObject({ payment_status: 'paid', status: 'PAID' });
  }).toPass({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Check again' }).waitFor({ state: 'detached', timeout: 1000 }).catch(() => undefined);
  await page.reload();
  const paidRow = page.getByRole('row').filter({ hasText: orderNumber });
  await expect(paidRow.getByText('PAID', { exact: true })).toBeVisible();
  await expect(paidRow.getByText('Payment unconfirmed, check the gateway panel')).toHaveCount(0);
  await shopper.close();
});
