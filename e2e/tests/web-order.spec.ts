import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.21' };

// Online Store step 5c-2: a customer orders on the shop's website and the shop follows the order through the POS.
// The storefront (port 3003) is a separate app; the shop is the Host header (consumer1.localhost). The journey sets the
// shop up through the API (store published, a product with a category, stock in the Online branch, the product published),
// then drives the real storefront in a browser: browse, cart, checkout, success page, order tracking. The POS side is
// driven in the consumer app: the order shows in Online Orders with its address, staff confirm it (it now counts as a sale and
// the invoice event is written once), and the customer's tracking page follows the status. A blocked number is refused with
// the neutral sentence. Screenshots at ~1280px and ~390px go to E2E_SHOTS when it is set (never into git).
// Named to sort after the SMS journeys: confirming the order sends the invoice, which uses the shop's message log.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const PHONE = `0173${tail}1`;
const OTHER_PHONE = `0173${tail}2`;
const REFUSED = 'We could not place this order. Please call the shop.';

test('[E2E-J26] web order: the customer orders on the website, tracks it, and the shop confirms it in the POS', async ({ consumerPage: page, api, db, browser }, info) => {
  // ---- Setup through the API
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  expect(online, 'the Online branch exists').toBeTruthy();
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });

  const category = await api.post('/consumer/categories', { name: `E2E Web ${tail}` });
  const name = `Web Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  const variant = product.variants[0];
  await api.post('/consumer/inventory/batches', {
    variant_id: variant.id, branch_id: online.id, batch_number: `W-${STAMP}`, quantity: 20, cost_price: '700', regular_price: '1250', payments: [],
  });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });

  // ---- The customer browses and orders
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const site = await shopper.newPage();
  await site.goto(`${SHOP}/products`);
  await expect(site.getByRole('link', { name: new RegExp(name) }).first()).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/web-products-desktop.png`, fullPage: true });
  await site.getByRole('link', { name: new RegExp(name) }).first().click();
  await expect(site.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(site.getByText('In stock')).toBeVisible();
  await site.getByRole('button', { name: 'Add to cart' }).click();
  await site.goto(`${SHOP}/checkout`);
  await expect(site.getByRole('heading', { name: 'Checkout' })).toBeVisible();
  // Delivery area, then the price comes from the server
  await site.getByLabel('Outside Dhaka').check();
  await expect(site.getByText('Online ordering is not open yet')).toHaveCount(0);
  await site.getByLabel('Name', { exact: true }).fill('Rina Akter');
  await site.getByLabel('Mobile number').fill(PHONE);
  await site.getByLabel('Address', { exact: true }).fill('House 5, Road 3, Zindabazar');
  await site.getByLabel('District (optional)').fill('Sylhet');
  await site.getByLabel('Note for the shop (optional)').fill('Call at the gate');
  await site.getByLabel(/I agree/).check();
  const total = site.getByRole('complementary', { name: 'Order summary' });
  await expect(total).toContainText('৳1,380');
  await expect(site.getByRole('button', { name: /Place order/ })).toBeEnabled();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/web-checkout-desktop.png`, fullPage: true });
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'Thank you, your order is placed' })).toBeVisible();
  const orderNumber = (await site.getByText(/^W-\d+$/).first().textContent())!.trim();
  expect(orderNumber).toMatch(/^W-\d+$/);
  await expect(site.getByText('Pay ৳1,380 in cash when it arrives')).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/web-success-desktop.png`, fullPage: true });

  // ---- The order in the database: priced by the server, stock held in the Online branch, PENDING, no sale event yet
  const [sale] = await db.rows(
    `SELECT s.id, s.online_order_status, s.stock_state, s.branch_id, s.total_amount, s.shipping_cost, s.customer_phone, s.payment_status, s.confirmed_at,
            m.ship_address, m.ship_area, m.ship_district, m.ship_note, m.source
       FROM sales s JOIN online_order_meta m ON m.sale_id = s.id WHERE s.sale_number = $1 AND s.consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')`,
    [orderNumber],
  );
  expect(sale).toMatchObject({
    online_order_status: 'PENDING', stock_state: 'HELD', branch_id: online.id, customer_phone: PHONE, payment_status: 'due', confirmed_at: null,
    ship_address: 'House 5, Road 3, Zindabazar', ship_area: 'OUTSIDE_DHAKA', ship_district: 'Sylhet', ship_note: 'Call at the gate', source: 'WEB',
  });
  expect(Number(sale.total_amount)).toBe(1380);
  expect(Number(sale.shipping_cost)).toBe(130);
  const [held] = await db.rows('SELECT quantity::float8 AS quantity, reserved_quantity::float8 AS reserved_quantity FROM inventory_batches WHERE variant_id = $1 AND branch_id = $2', [variant.id, online.id]);
  expect(held).toMatchObject({ quantity: 20, reserved_quantity: 1 });
  expect(await db.rows('SELECT 1 FROM outbox_events WHERE idempotency_key = $1', [`sale.created:${sale.id}`])).toHaveLength(0);
  expect(await db.rows("SELECT 1 FROM outbox_events WHERE idempotency_key = $1", [`online_order.placed:${sale.id}`])).toHaveLength(1);

  // ---- The customer follows the order: wrong phone is one plain sentence, the right one shows it
  await site.goto(`${SHOP}/track`);
  await site.getByLabel('Order number').fill(orderNumber);
  await site.getByLabel('Mobile number').fill(OTHER_PHONE);
  await site.getByRole('button', { name: 'Find my order' }).click();
  await expect(site.locator('p[role="alert"]')).toHaveText('We could not find that order. Check the number and phone.');
  await site.getByLabel('Mobile number').fill(PHONE);
  await site.getByRole('button', { name: 'Find my order' }).click();
  await expect(site.getByRole('status')).toHaveText('We received your order');
  await expect(site.getByText('Delivering to: Outside Dhaka, Sylhet')).toBeVisible();
  await expect(site.getByText('Zindabazar')).toHaveCount(0);
  await expect(site.getByText(PHONE)).toHaveCount(0); // the page never prints the phone
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/web-track-desktop.png`, fullPage: true });

  // ---- The shop sees it in Online Orders, with the address, and confirms it
  await page.goto(`${CONSUMER}/online-orders`);
  const row = page.getByRole('row').filter({ hasText: orderNumber });
  await expect(row).toContainText('Website');
  await expect(row).toContainText('House 5, Road 3, Zindabazar, Sylhet (Outside Dhaka)');
  await expect(row).toContainText('Note: Call at the gate');
  await expect(row).toContainText('Stock held');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/web-online-orders-desktop.png`, fullPage: true });
  await row.getByRole('button', { name: /Edit Order/ }).click();
  const edit = page.getByRole('dialog').filter({ hasText: 'Edit Online Order' });
  await edit.locator('.ant-select').first().click();
  await page.locator('.ant-select-item-option').filter({ hasText: /^Confirmed$/ }).click();
  await edit.getByRole('button', { name: 'OK' }).click();
  await expect(row).toContainText('Confirmed');
  expect(await db.rows('SELECT status FROM outbox_events WHERE idempotency_key = $1', [`sale.created:${sale.id}`])).toHaveLength(1);
  await site.goto(`${SHOP}/track?order=${orderNumber}&phone=${PHONE}`);
  await expect(site.getByRole('status')).toHaveText('Confirmed');

  // ---- Out for delivery takes the stock out; the page says so
  await api.patch(`/consumer/sales/online-orders/${sale.id}/status`, { status: 'OUT_FOR_DELIVERY' });
  const [out] = await db.rows('SELECT quantity::float8 AS quantity, reserved_quantity::float8 AS reserved_quantity FROM inventory_batches WHERE variant_id = $1 AND branch_id = $2', [variant.id, online.id]);
  expect(out).toMatchObject({ quantity: 19, reserved_quantity: 0 });
  await site.reload();
  await expect(site.getByRole('status')).toHaveText('Out for delivery');

  // ---- A blocked number gets the neutral sentence and no order
  await api.post('/consumer/store/blocked-phones', { phone: OTHER_PHONE, reason: 'e2e J26' });
  await site.goto(`${SHOP}/products`);
  await site.getByRole('link', { name: new RegExp(name) }).first().click();
  await site.getByRole('button', { name: 'Add to cart' }).click();
  await site.goto(`${SHOP}/checkout`);
  await site.getByLabel('Name', { exact: true }).fill('Fake Buyer');
  await site.getByLabel('Mobile number').fill(OTHER_PHONE);
  await site.getByLabel('Address', { exact: true }).fill('House 9, Road 1, Dhanmondi');
  await site.getByLabel(/I agree/).check();
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.locator('p[role="alert"]')).toHaveText(REFUSED);
  expect(await db.rows("SELECT 1 FROM sales WHERE customer_phone = $1", [OTHER_PHONE])).toHaveLength(0);

  // ---- Phone width: the same pages stay usable
  if (SHOTS) {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: VISITOR_IP });
    const small = await phone.newPage();
    await small.goto(`${SHOP}/products`);
    await small.screenshot({ path: `${SHOTS}/web-products-phone.png`, fullPage: true });
    await small.goto(`${SHOP}/track?order=${orderNumber}&phone=${PHONE}`);
    await small.screenshot({ path: `${SHOTS}/web-track-phone.png`, fullPage: true });
    await small.goto(`${SHOP}/checkout`);
    await small.screenshot({ path: `${SHOTS}/web-checkout-phone.png`, fullPage: true });
    await phone.close();
  }
  await shopper.close();
  info.annotations.push({ type: 'order', description: orderNumber });
});
