import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.32' };

// D-120: cancelling a website order that was paid through a gateway. The dialog says money was received and how much, makes staff
// choose, refunds to the gateway (the mock records it) and the order is cancelled with stock back. Screenshots go to E2E_SHOTS.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const SSL = { store_id: 'teststore001', store_passwd: 'teststore001@ssl' };
const SSL_MOCK = 'http://localhost:3911';

test('[E2E-J32] cancelling a paid web order: the dialog shows the money, asks for a choice, refunds to the gateway and cancels', async ({ consumerPage: page, api, db, browser }) => {
  test.setTimeout(300_000);
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });
  const category = await api.post('/consumer/categories', { name: `E2E Cancel ${tail}` });
  const name = `Cancel Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  await api.post('/consumer/inventory/batches', { variant_id: product.variants[0].id, branch_id: online.id, batch_number: `C-${STAMP}`, quantity: 30, cost_price: '700', regular_price: '1250', payments: [] });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });
  await api.put('/consumer/store/payments/gateways/sslcommerz/credentials', { mode: 'SANDBOX', fields: SSL });
  expect((await api.post('/consumer/store/payments/gateways/sslcommerz/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/sslcommerz', { enabled: true });

  // ---- The customer orders and pays on the gateway's page
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const site = await shopper.newPage();
  const PHONE = `0176${tail}1`;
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
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'SSLCommerz (mock)' })).toBeVisible();
  const [attempt] = await db.rows('SELECT a.id, a.sale_id, s.sale_number FROM payment_attempts a JOIN sales s ON s.id = a.sale_id WHERE s.customer_phone = $1 ORDER BY a.created_at DESC LIMIT 1', [PHONE]);
  const done = await fetch(`${SSL_MOCK}/__mock/complete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ tran_id: attempt.id, outcome: 'success' }).toString() });
  expect(done.ok).toBe(true);
  await expect(async () => {
    const [paid] = await db.rows('SELECT s.payment_status, a.status FROM sales s JOIN payment_attempts a ON a.sale_id = s.id WHERE a.id = $1', [attempt.id]);
    expect(paid).toMatchObject({ payment_status: 'paid', status: 'PAID' });
  }).toPass({ timeout: 20_000 });
  await shopper.close();
  const orderNumber = attempt.sale_number as string;

  // ---- Staff confirm it, then cancel it
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${CONSUMER}/online-orders`);
  const row = page.getByRole('row').filter({ hasText: orderNumber });
  await row.getByRole('button', { name: /Edit Order/ }).click();
  let dialog = page.getByRole('dialog');
  await dialog.locator('.ant-select-selector').first().click();
  await page.locator('.ant-select-item').filter({ hasText: 'Confirmed' }).click();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('Order updated successfully')).toBeVisible();

  await row.getByRole('button', { name: /Edit Order/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.locator('.ant-select-selector').first().click();
  await page.locator('.ant-select-item').filter({ hasText: 'Cancelled' }).click();
  await dialog.getByText(/Edit Online Order/).click();
  await expect(dialog.getByText(/Money was received on this order/)).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Refund .* to the online gateway \(SSLCommerz\)/ })).toBeEnabled();
  await expect(dialog.getByRole('radio', { name: /Cancel without a refund/ })).not.toBeChecked();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cancel-dialog-desktop.png`, fullPage: true });
  // Nothing chosen: the dialog asks, the order stays
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog.getByText('Choose whether to refund the money')).toBeVisible();
  await expect(page.getByText('Failed to update order status')).toHaveCount(0);
  const [still] = await db.rows('SELECT online_order_status FROM sales WHERE id = $1', [attempt.sale_id]);
  expect(still.online_order_status).toBe('CONFIRMED');
  await dialog.getByRole('radio', { name: /Refund .* to the online gateway/ }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cancel-dialog-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText(/Order cancelled/).first()).toBeVisible();

  const [after] = await db.rows('SELECT s.online_order_status, s.total_amount FROM sales s WHERE s.id = $1', [attempt.sale_id]);
  expect(after.online_order_status).toBe('CANCELLED');
  const refunds = await db.rows('SELECT amount, status FROM payment_refunds WHERE attempt_id = $1', [attempt.id]);
  expect(refunds).toHaveLength(1);
  expect(Number(refunds[0].amount)).toBe(Number(after.total_amount));
  const [record] = await db.rows('SELECT choice, refund_status FROM online_order_cancellations WHERE sale_id = $1', [attempt.sale_id]);
  expect(record.choice).toBe('REFUND_TO_GATEWAY');
  await page.reload();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cancel-done-desktop.png`, fullPage: true });
});
