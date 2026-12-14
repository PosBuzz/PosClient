import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.22' };

// Online Store step 6: a customer pays for a web order through a payment gateway and the shop follows the money in the POS.
// The gateways are the SSLCommerz and bKash mocks (backend/test/payment-mocks), started by playwright.config. The journey sets the
// gateway up in the POS (keys, test, switch On), then drives the real storefront: card/wallet payment on the SSLCommerz mock page,
// a failed payment tried again, a bKash payment, and a bKash "send money" order the shop verifies. In the POS it checks the order
// shows as paid and a gateway refund through Returns reaches the mock. Screenshots at ~1280px and ~390px go to E2E_SHOTS when set.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const SSL = { store_id: 'teststore001', store_passwd: 'teststore001@ssl' };
const BKASH = { username: 'test-user-not-real', password: 'test-password-not-real', app_key: 'test-app-key-not-real', app_secret: 'test-app-secret-not-real' };

test('[E2E-J27] web payment: the customer pays through a gateway and the shop sees the money, verifies send money and refunds', async ({ consumerPage: page, api, db, browser }) => {
  test.setTimeout(300_000);
  // ---- Setup: store, a product with stock in the Online branch
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });
  const category = await api.post('/consumer/categories', { name: `E2E Pay ${tail}` });
  const name = `Pay Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  const variant = product.variants[0];
  await api.post('/consumer/inventory/batches', { variant_id: variant.id, branch_id: online.id, batch_number: `P-${STAMP}`, quantity: 30, cost_price: '700', regular_price: '1250', payments: [] });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });

  // ---- The owner sets SSLCommerz up on the Payments screen: wrong password, then the right one, test, On
  await page.goto(`${CONSUMER}/online-store/payments`);
  await expect(page.getByText('SSLCommerz', { exact: true }).first()).toBeVisible();
  const card = page.locator('.ant-card').filter({ has: page.getByText('SSLCommerz', { exact: true }) }).first();
  await card.getByLabel('Store ID').fill(SSL.store_id);
  await card.getByLabel('Store password').fill('wrong-password');
  await card.getByRole('button', { name: 'Save keys' }).click();
  await expect(page.getByText(/Keys saved/)).toBeVisible();
  await card.getByRole('button', { name: 'Test connection' }).click();
  await expect(card.getByText('Wrong store ID or password.')).toBeVisible();
  await card.getByRole('switch', { name: 'SSLCommerz on or off' }).click();
  // the "Keys saved. Test the connection before turning it on." toast can still be on screen, so match the server's refusal exactly
  await expect(page.getByText('Test the connection in Sandbox mode before turning it on.', { exact: true })).toBeVisible();
  await card.getByLabel('Store password').fill(SSL.store_passwd);
  await card.getByRole('button', { name: 'Save keys' }).click();
  await expect(card.getByPlaceholder('••••@ssl')).toBeVisible();
  await card.getByRole('button', { name: 'Test connection' }).click();
  await expect(card.getByText('Connected to SSLCommerz.')).toBeVisible();
  await card.getByRole('switch', { name: 'SSLCommerz on or off' }).click();
  await expect(card.getByRole('switch', { name: 'SSLCommerz on or off' })).toBeChecked();
  await expect(card.locator('.ant-card-head .ant-tag')).toHaveText('On');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pay-settings-desktop.png`, fullPage: true, animations: 'disabled' });
  // On a phone the status stays visible beside the controls (it was once squeezed out of the card header)
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card.locator('.ant-card-head .ant-tag')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 720 });
  // The keys never reach the browser again, the database keeps them sealed
  const [row] = await db.rows("SELECT credentials_enc, credentials_hint::text AS hint FROM store_payment_gateways WHERE gateway = 'SSLCOMMERZ' AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')");
  expect(row.credentials_enc).toMatch(/^v1\./);
  expect(row.credentials_enc + row.hint).not.toContain(SSL.store_passwd);

  // bKash gateway and manual bKash through the API (same routes the screen calls)
  await api.put('/consumer/store/payments/gateways/bkash/credentials', { mode: 'SANDBOX', fields: BKASH });
  expect((await api.post('/consumer/store/payments/gateways/bkash/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/bkash', { enabled: true });
  await api.patch('/consumer/store/payments/manual/bkash', { enabled: true, account_number: '01712345678', instructions: 'Use Send Money, not Payment.' });

  // ---- The customer pays through SSLCommerz
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const site = await shopper.newPage();
  const fillCheckout = async (phone: string) => {
    // Found by search: the full listing may still be the cached one an earlier journey loaded
    await site.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
    await site.getByRole('link', { name: new RegExp(name) }).first().click();
    await site.getByRole('button', { name: 'Add to cart' }).click();
    await site.goto(`${SHOP}/checkout`);
    // The storefront caches the shop's settings; saving on Payments clears that in the background (at the latest it expires in 15s)
    await expect(async () => {
      await site.reload();
      await expect(site.getByRole('radio', { name: /bKash \(Send Money\)/ })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 40_000 });
    await site.getByLabel('Name', { exact: true }).fill('Rina Akter');
    await site.getByLabel('Mobile number').fill(phone);
    await site.getByLabel('Address', { exact: true }).fill('House 5, Road 3, Zindabazar');
    await site.getByLabel(/I agree/).check();
    await expect(site.getByRole('button', { name: /Place order/ })).toBeEnabled();
  };
  const PHONE = `0174${tail}1`;
  await fillCheckout(PHONE);
  await expect(site.getByRole('radio', { name: 'Cash on delivery' })).toBeVisible();
  await expect(site.getByRole('radio', { name: /bKash \(Send Money\)/ })).toBeVisible();
  await expect(site.getByText('Test mode: no real money').first()).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay-checkout-desktop.png`, fullPage: true });
  await site.getByRole('radio', { name: /SSLCommerz/ }).check();
  await site.getByRole('button', { name: /Place order/ }).click();
  // The gateway's own page (the mock), then back to the shop
  await expect(site.getByRole('heading', { name: 'SSLCommerz (mock)' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay-gateway-desktop.png` });
  await site.getByRole('button', { name: 'Fail' }).click();
  await expect(site.getByRole('heading', { name: 'Payment Failed' })).toBeVisible();
  const failedOrder = (await site.getByText(/^W-\d+$/).first().textContent())!.trim();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay-failed-desktop.png` });
  let [sale] = await db.rows("SELECT id, payment_status, received_amount FROM sales WHERE sale_number = $1 AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')", [failedOrder]);
  expect(sale).toMatchObject({ payment_status: 'due' });
  expect(Number(sale.received_amount)).toBe(0);
  // Try again: the phone proves the order is theirs, and this time the customer pays
  await site.getByLabel('Mobile number you ordered with').fill(PHONE);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'SSLCommerz (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay-received-desktop.png` });
  // A refresh of the result page changes nothing
  await site.reload();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  [sale] = await db.rows("SELECT id, payment_status, received_amount, cod_amount FROM sales WHERE sale_number = $1 AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')", [failedOrder]);
  expect(sale.payment_status).toBe('paid');
  expect(Number(sale.received_amount)).toBe(1330);
  expect(Number(sale.cod_amount)).toBe(0);
  const payments = await db.rows("SELECT payment_method, amount, reference FROM sale_payments WHERE sale_id = $1", [sale.id]);
  expect(payments).toEqual([expect.objectContaining({ payment_method: 'ONLINE_GATEWAY' })]);
  const attempts = await db.rows("SELECT status, failure_reason FROM payment_attempts WHERE sale_id = $1 ORDER BY created_at", [sale.id]);
  expect(attempts.map((a) => a.status)).toEqual(['FAILED', 'PAID']);
  await site.goto(`${SHOP}/track?order=${failedOrder}&phone=${PHONE}`);
  await expect(site.getByText('Paid', { exact: true }).first()).toBeVisible();

  // ---- The shop sees it in Online Orders, confirms it, sends it out, and refunds part of it through Returns
  await page.goto(`${CONSUMER}/online-orders`);
  const row1 = page.getByRole('row').filter({ hasText: failedOrder });
  await expect(row1).toBeVisible();
  await row1.getByRole('button', { name: 'Payment' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: `Payment for ${failedOrder}` });
  await expect(dialog.getByText('Online payment', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/SSLCommerz \(Sandbox\): ৳1330.00, paid/)).toBeVisible();
  await expect(dialog.getByText(/SSLCommerz \(Sandbox\): ৳1330.00, failed/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pay-pos-order-desktop.png`, animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await api.patch(`/consumer/sales/online-orders/${sale.id}/status`, { status: 'CONFIRMED' });
  await api.patch(`/consumer/sales/online-orders/${sale.id}/status`, { status: 'OUT_FOR_DELIVERY' });
  const saleDetail = await api.get(`/consumer/sales/${sale.id}`);
  const line = saleDetail.items[0];
  const batch = (await db.rows('SELECT batch_id FROM sale_item_batches WHERE sale_item_id = $1 LIMIT 1', [line.id]))[0];
  const refunded = await api.post('/consumer/returns', {
    original_sale_id: sale.id, branch_id: online.id, reason: 'Defective',
    items: [{ sale_item_id: line.id, variant_id: variant.id, batch_id: batch.batch_id, quantity: 1 }],
    payments: [{ payment_method: 'ONLINE_GATEWAY', amount: 1250 }],
  });
  // SSLCommerz only starts a refund: it stays pending until the gateway says the money is back (D-100)
  expect(refunded.gateway_refunds).toEqual([expect.objectContaining({ status: 'PENDING' })]);
  const [after] = await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1 AND status <> 'FAILED'", [sale.id]);
  expect(after.status).toBe('PARTIAL_REFUNDED');
  await page.goto(`${CONSUMER}/online-orders`);
  await page.getByRole('row').filter({ hasText: failedOrder }).getByRole('button', { name: 'Payment' }).click();
  await expect(page.getByRole('dialog').getByText(/Refund ৳1250.00: started, not paid back yet/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pay-pos-refund-desktop.png`, animations: 'disabled' });

  // ---- bKash: the gateway page dies (bKash's does on a refresh); the customer pays again from the tracking page, cancels, then pays
  const BK = `0175${tail}2`;
  await fillCheckout(BK);
  await site.getByRole('radio', { name: /^bKash(?! \()/ }).check();
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'bKash (mock)' })).toBeVisible();
  const [unpaid] = await db.rows("SELECT sale_number FROM sales WHERE customer_phone = $1 AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')", [BK]);
  const bkOrder = unpaid.sale_number as string;
  // Back from the dead page: the cart is gone, but the checkout still names the order and leads to it
  await site.goBack();
  const toOrder = site.getByRole('link', { name: 'open it to pay' });
  await expect(toOrder).toBeVisible();
  if (SHOTS) {
    await site.screenshot({ path: `${SHOTS}/pay-back-desktop.png` });
    await site.setViewportSize({ width: 390, height: 844 });
    await site.screenshot({ path: `${SHOTS}/pay-back-phone.png` });
    await site.setViewportSize({ width: 1280, height: 900 });
  }
  await toOrder.click();
  await expect(site.getByRole('heading', { name: 'Pay for this order' })).toBeVisible();
  if (SHOTS) {
    await site.screenshot({ path: `${SHOTS}/pay-track-desktop.png`, fullPage: true });
    await site.setViewportSize({ width: 390, height: 844 });
    await site.screenshot({ path: `${SHOTS}/pay-track-phone.png`, fullPage: true });
    await site.setViewportSize({ width: 1280, height: 900 });
  }
  await site.getByRole('button', { name: 'Pay with bKash' }).click();
  await expect(site.getByRole('heading', { name: 'bKash (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Cancel' }).click();
  await expect(site.getByRole('heading', { name: 'Payment Cancelled' })).toBeVisible();
  await expect(site.getByText('You cancelled the payment in bKash and nothing was charged.')).toBeVisible();
  if (SHOTS) {
    await site.screenshot({ path: `${SHOTS}/pay-cancelled-desktop.png` });
    await site.setViewportSize({ width: 390, height: 844 });
    await site.screenshot({ path: `${SHOTS}/pay-cancelled-phone.png` });
    await site.setViewportSize({ width: 1280, height: 900 });
  }
  await site.getByLabel('Mobile number you ordered with').fill(BK);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await site.getByRole('button', { name: 'Confirm payment' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  const [bk] = await db.rows("SELECT s.payment_status, a.gateway, a.status FROM sales s JOIN payment_attempts a ON a.sale_id = s.id WHERE s.sale_number = $1 AND s.consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1') AND a.status = 'PAID'", [bkOrder]);
  expect(bk).toMatchObject({ payment_status: 'paid', gateway: 'BKASH', status: 'PAID' });

  // ---- Send money: the customer gives a transaction ID, the shop verifies it
  const NG = `0176${tail}3`;
  await fillCheckout(NG);
  await site.getByRole('radio', { name: /bKash \(Send Money\)/ }).check();
  await expect(site.getByText('01712345678').first()).toBeVisible();
  await site.getByLabel('Transaction ID').fill(`TX${tail}ABCD`);
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay-manual-desktop.png`, fullPage: true });
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByText(/The shop will check your bKash payment/)).toBeVisible();
  const manualOrder = (await site.getByText(/^W-\d+$/).first().textContent())!.trim();
  await page.goto(`${CONSUMER}/online-orders`);
  await page.getByRole('row').filter({ hasText: manualOrder }).getByRole('button', { name: 'Payment' }).click();
  const verify = page.getByRole('dialog').filter({ hasText: `Payment for ${manualOrder}` });
  await expect(verify.getByText(`TX${tail}ABCD`)).toBeVisible();
  await verify.getByRole('button', { name: 'Verify payment' }).click();
  await page.getByRole('button', { name: 'Yes, verify' }).click();
  await expect(verify.getByText(/PAID/)).toBeVisible();
  const [manual] = await db.rows("SELECT s.payment_status, p.payment_method, p.reference FROM sales s JOIN sale_payments p ON p.sale_id = s.id WHERE s.sale_number = $1 AND s.consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')", [manualOrder]);
  expect(manual).toMatchObject({ payment_status: 'paid', payment_method: 'MFS', reference: `bKash TX${tail}ABCD` });

  // ---- Phone width
  if (SHOTS) {
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: VISITOR_IP });
    const small = await phoneCtx.newPage();
    await small.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
    await small.getByRole('link', { name: new RegExp(name) }).first().click();
    await small.getByRole('button', { name: 'Add to cart' }).click();
    await small.goto(`${SHOP}/checkout`);
    await small.screenshot({ path: `${SHOTS}/pay-checkout-phone.png`, fullPage: true });
    await small.goto(`${SHOP}/pay/result/sslcommerz/pa_000000000000000000000000`);
    await small.screenshot({ path: `${SHOTS}/pay-result-phone.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${CONSUMER}/online-store/payments`);
    await expect(page.getByRole('switch', { name: 'SSLCommerz on or off' })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/pay-settings-phone.png`, fullPage: true });
    await page.goto(`${CONSUMER}/online-orders`);
    const paidRow = page.getByRole('row').filter({ hasText: failedOrder });
    await paidRow.getByRole('button', { name: 'Payment' }).click();
    await expect(page.getByRole('dialog').getByText(/started, not paid back yet/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/pay-pos-refund-phone.png`, animations: 'disabled' });
    await phoneCtx.close();
  }
  await shopper.close();
});
