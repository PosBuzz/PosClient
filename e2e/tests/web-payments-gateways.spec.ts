import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// Each journey is its own visitor: the storefront limits orders to 10 a minute per address (read from x-real-ip, which nginx sets in production)
const VISITOR_IP = { 'x-real-ip': '198.51.100.30' };

// Online Store step 9, journey J30 (PayStation added with D-103): aamarPay, ShurjoPay, PortWallet, EPS and PayStation, each against its mock (backend/test/payment-mocks, started by
// playwright.config). The owner sets aamarPay up on the Payments screen and the other two through the same routes; customers pay, fail
// and cancel on the mock pages; the shop sees the money in Online Orders; a PortWallet refund through Returns stays "pending" and
// aamarPay offers no refund. The mocks send the IPNs (aamarPay after its support registers the address, PortWallet with each
// invoice), so the IPN-before-return race runs against the real API. Screenshots at ~1280px and ~390px go to E2E_SHOTS when set.
// The file name sorts after web-payment (J27) on purpose, and the journey switches its gateways Off at the end.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const SHOP = 'http://consumer1.localhost:3003';
const SHOTS = process.env.E2E_SHOTS;
const MOCK = { aamarpay: 'http://127.0.0.1:3914', shurjopay: 'http://127.0.0.1:3915', portwallet: 'http://127.0.0.1:3916', paystation: 'http://127.0.0.1:3918' };
const AAMAR = { store_id: 'aamarmockstore', signature_key: 'mock-aamarpay-signature-key' };
const SHURJO = { username: 'sp_mock', password: 'pyaabhmf', prefix: 'NOK' };
const PORT = { app_key: 'pwtestappkey', secret_key: 'pwtestsecret' };
const PAYSTATION = { merchant_id: '900-mockpaystation', password: 'mock-paystation-password' };
const EPS = { merchant_id: '11111111-1111-4111-8111-111111111111', store_id: '22222222-2222-4222-8222-222222222222', username: 'eps-mock@example.test', password: 'eps-mock-password', hash_key: 'mock-eps-hash-key' };

test('[E2E-J30] web payments II: aamarPay, ShurjoPay, PortWallet, EPS and PayStation take payments, show failures and cancels, and PortWallet refunds stay pending', async ({ consumerPage: page, api, db, browser }) => {
  test.setTimeout(300_000);
  // ---- Setup: store, a product with stock in the Online branch
  const settings = await api.get('/consumer/store/settings');
  const online = settings.online_branch;
  if (settings.status !== 'LIVE') await api.post('/consumer/store/publish', {});
  await api.patch('/consumer/store/settings', { inside_dhaka: 80, outside_dhaka: 130, free_over: null });
  const category = await api.post('/consumer/categories', { name: `E2E Pay2 ${tail}` });
  const name = `Gateway Panjabi ${tail}`;
  let units = await api.get('/consumer/units');
  if (!units.length) units = [await api.post('/consumer/units', { name: 'Piece' })];
  const product = await api.post('/consumer/products', {
    name, has_variants: false, tax: 0, tax_method: 'EXCLUSIVE', tag_ids: [], category_id: category.id,
    variants: [{ name: 'Default', regular_price: '1250', sale_unit_id: units[0].id, purchase_unit_id: units[0].id, alert_quantity: 2 }],
  });
  const variant = product.variants[0];
  await api.post('/consumer/inventory/batches', { variant_id: variant.id, branch_id: online.id, batch_number: `G-${STAMP}`, quantity: 30, cost_price: '700', regular_price: '1250', payments: [] });
  await api.post('/consumer/store/products/publish', { product_ids: [product.id] });

  // ---- The owner sets aamarPay up on the Payments screen: the form comes from the gateway's required fields
  await page.goto(`${CONSUMER}/online-store/payments`);
  const cardOf = (label: string) => page.locator('.ant-card').filter({ has: page.getByText(label, { exact: true }) }).first();
  for (const label of ['aamarPay', 'ShurjoPay', 'PortWallet', 'EPS', 'PayStation']) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  const aamar = cardOf('aamarPay');
  await aamar.getByLabel('Store ID').fill(AAMAR.store_id);
  await aamar.getByLabel('Signature key').fill('wrong-signature-key');
  await aamar.getByRole('button', { name: 'Save keys' }).click();
  await expect(page.getByText(/Keys saved/)).toBeVisible();
  await aamar.getByRole('button', { name: 'Test connection' }).click();
  await expect(aamar.getByText('Wrong store ID or signature key.')).toBeVisible();
  await aamar.getByLabel('Signature key').fill(AAMAR.signature_key);
  await aamar.getByRole('button', { name: 'Save keys' }).click();
  await expect(aamar.getByPlaceholder(/^••••/)).toBeVisible();
  await aamar.getByRole('button', { name: 'Test connection' }).click();
  await expect(aamar.getByText('Connected to aamarPay.')).toBeVisible();
  await aamar.getByRole('switch', { name: 'aamarPay on or off' }).click();
  await expect(aamar.getByRole('switch', { name: 'aamarPay on or off' })).toBeChecked();
  // aamarPay's IPN address is given to its support: the mock is told it
  const overview = await api.get('/consumer/store/payments');
  const ipn = overview.gateways.find((g: { gateway: string }) => g.gateway === 'aamarpay').webhook;
  expect(ipn.setup).toBe('ask-support');
  await expect(aamar.getByText(ipn.url)).toBeVisible();
  const told = await fetch(`${MOCK.aamarpay}/__mock/ipn-target`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ url: ipn.url }).toString() });
  expect(told.ok).toBe(true);
  // ShurjoPay and PortWallet through the same routes the screen calls
  await api.put('/consumer/store/payments/gateways/shurjopay/credentials', { mode: 'SANDBOX', fields: SHURJO });
  expect((await api.post('/consumer/store/payments/gateways/shurjopay/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/shurjopay', { enabled: true });
  await api.put('/consumer/store/payments/gateways/portwallet/credentials', { mode: 'SANDBOX', fields: PORT });
  expect((await api.post('/consumer/store/payments/gateways/portwallet/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/portwallet', { enabled: true });
  await api.put('/consumer/store/payments/gateways/eps/credentials', { mode: 'SANDBOX', fields: EPS });
  expect((await api.post('/consumer/store/payments/gateways/eps/test', {})).ok).toBe(true);
  await api.patch('/consumer/store/payments/gateways/eps', { enabled: true });
  await page.reload();
  // PayStation through the screen: a wrong password is refused in plain words, then the right one connects and it goes On
  const pay = cardOf('PayStation');
  await pay.getByLabel('Merchant ID').fill(PAYSTATION.merchant_id);
  await pay.getByLabel('Password').fill('wrong-password');
  await pay.getByRole('button', { name: 'Save keys' }).click();
  await expect(page.getByText(/Keys saved/)).toBeVisible();
  await pay.getByRole('button', { name: 'Test connection' }).click();
  await expect(pay.getByText('Wrong merchant ID or password.')).toBeVisible();
  await pay.getByLabel('Password').fill(PAYSTATION.password);
  await pay.getByRole('button', { name: 'Save keys' }).click();
  await expect(pay.getByPlaceholder(/^••••/)).toBeVisible();
  await pay.getByRole('button', { name: 'Test connection' }).click();
  await expect(pay.getByText('Connected to PayStation.')).toBeVisible();
  await pay.getByRole('switch', { name: 'PayStation on or off' }).click();
  await expect(pay.getByRole('switch', { name: 'PayStation on or off' })).toBeChecked();
  // PayStation's notice address is given to its support: the mock is told it
  const psOverview = await api.get('/consumer/store/payments');
  const psIpn = psOverview.gateways.find((g: { gateway: string }) => g.gateway === 'paystation').webhook;
  expect(psIpn.setup).toBe('ask-support');
  await expect(pay.getByText(psIpn.url)).toBeVisible();
  expect((await fetch(`${MOCK.paystation}/__mock/ipn-target`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ url: psIpn.url }).toString() })).ok).toBe(true);
  await page.reload();
  // ShurjoPay's notice is a POST to an address the shop gives them (D-102); EPS has no address at all
  await expect(cardOf('ShurjoPay').getByText(/Notification \(IPN\) address: /)).toBeVisible();
  await expect(cardOf('EPS').getByText(/payments need no notification address/)).toBeVisible();
  if (SHOTS) {
    await cardOf('ShurjoPay').screenshot({ path: `${SHOTS}/pay2-shurjopay-card-desktop.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await cardOf('ShurjoPay').screenshot({ path: `${SHOTS}/pay2-shurjopay-card-phone.png` });
    await cardOf('PayStation').screenshot({ path: `${SHOTS}/pay3-paystation-card-phone.png` });
    await page.setViewportSize({ width: 1280, height: 720 });
    await cardOf('PayStation').screenshot({ path: `${SHOTS}/pay3-paystation-card-desktop.png` });
  }
  for (const label of ['aamarPay', 'ShurjoPay', 'PortWallet', 'EPS', 'PayStation']) await expect(cardOf(label).locator('.ant-card-head .ant-tag')).toHaveText('On');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pay2-settings-desktop.png`, fullPage: true, animations: 'disabled' });
  // The keys never reach the browser again, the database keeps them sealed
  const rows = await db.rows("SELECT gateway, credentials_enc, credentials_hint::text AS hint FROM store_payment_gateways WHERE gateway IN ('AAMARPAY','SHURJOPAY','PORTWALLET','EPS','PAYSTATION') AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')");
  expect(rows).toHaveLength(5);
  for (const r of rows) {
    expect(r.credentials_enc).toMatch(/^v1\./);
    for (const secret of [AAMAR.signature_key, SHURJO.password, PORT.secret_key, EPS.password, EPS.hash_key, PAYSTATION.password]) expect(r.credentials_enc + r.hint).not.toContain(secret);
  }

  // ---- The customer pays
  const shopper = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: VISITOR_IP });
  const site = await shopper.newPage();
  const fillCheckout = async (phone: string, method: RegExp) => {
    await site.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
    await site.getByRole('link', { name: new RegExp(name) }).first().click();
    await site.getByRole('button', { name: 'Add to cart' }).click();
    await site.goto(`${SHOP}/checkout`);
    // The storefront caches the shop's settings; saving on Payments clears that in the background (at the latest it expires in 15s)
    await expect(async () => {
      await site.reload();
      await expect(site.getByRole('radio', { name: method })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 40_000 });
    await site.getByLabel('Name', { exact: true }).fill('Rina Akter');
    await site.getByLabel('Mobile number').fill(phone);
    await site.getByLabel('Address', { exact: true }).fill('House 5, Road 3, Zindabazar');
    await site.getByLabel(/I agree/).check();
    await site.getByRole('radio', { name: method }).check();
    await expect(site.getByRole('button', { name: /Place order/ })).toBeEnabled();
  };
  const orderOnPage = async () => (await site.getByText(/^W-\d+$/).first().textContent())!.trim();
  const saleOf = async (order: string) => (await db.rows("SELECT id, payment_status, received_amount FROM sales WHERE sale_number = $1 AND consumer_id = (SELECT id FROM consumers WHERE subdomain = 'consumer1')", [order]))[0];

  // aamarPay: pays on its page; the IPN arrives before the browser does
  const AM = `0177${tail}1`;
  await fillCheckout(AM, /^aamarPay/);
  await expect(site.getByText('Test mode: no real money').first()).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay2-checkout-desktop.png`, fullPage: true });
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'aamarPay (mock)' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay2-aamarpay-page-desktop.png` });
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay2-received-desktop.png` });
  const amOrder = await orderOnPage();
  const amSale = await saleOf(amOrder);
  expect(amSale.payment_status).toBe('paid');
  expect(Number(amSale.received_amount)).toBe(1330);
  const [amLog] = await db.rows("SELECT count(*)::int AS n, bool_or(verified) AS verified FROM payment_webhook_logs WHERE gateway = 'AAMARPAY' AND attempt_id IN (SELECT id FROM payment_attempts WHERE sale_id = $1)", [amSale.id]);
  expect(amLog).toMatchObject({ n: 1, verified: true });
  expect(await db.rows("SELECT payment_method, reference FROM sale_payments WHERE sale_id = $1", [amSale.id])).toEqual([expect.objectContaining({ payment_method: 'ONLINE_GATEWAY', reference: expect.stringMatching(/^aamarPay /) })]);
  await site.reload();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  expect(await db.rows("SELECT 1 FROM sale_payments WHERE sale_id = $1", [amSale.id])).toHaveLength(1);

  // aamarPay: Cancel, then the same aamarPay page is paid after all (as the real one allows): the money is recorded on that attempt
  const AC = `0176${tail}5`;
  await fillCheckout(AC, /^aamarPay/);
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'aamarPay (mock)' })).toBeVisible();
  const samePage = site.url();
  await site.getByRole('button', { name: 'Cancel' }).click();
  await expect(site.getByRole('heading', { name: 'Payment cancelled' })).toBeVisible();
  const acOrder = await orderOnPage();
  expect((await saleOf(acOrder)).payment_status).toBe('due');
  await site.goto(samePage);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  const acSale = await saleOf(acOrder);
  expect(acSale.payment_status).toBe('paid');
  expect((await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1", [acSale.id])).map((a) => a.status)).toEqual(['PAID']);

  // ShurjoPay: a failed payment, then the retry pays (the return carries only ShurjoPay's order id)
  const SP = `0178${tail}2`;
  await fillCheckout(SP, /^ShurjoPay/);
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'ShurjoPay (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Fail' }).click();
  await expect(site.getByRole('heading', { name: 'Payment Failed' })).toBeVisible();
  const spOrder = await orderOnPage();
  expect((await saleOf(spOrder)).payment_status).toBe('due');
  await site.getByLabel('Mobile number you ordered with').fill(SP);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'ShurjoPay (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  const spSale = await saleOf(spOrder);
  expect(spSale.payment_status).toBe('paid');
  expect((await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1 ORDER BY created_at", [spSale.id])).map((a) => a.status)).toEqual(['FAILED', 'PAID']);

  // PortWallet: cancel, then pay
  const PW = `0179${tail}3`;
  await fillCheckout(PW, /^PortWallet/);
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'PortWallet (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Cancel' }).click();
  await expect(site.getByRole('heading', { name: 'Payment cancelled' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay2-cancelled-desktop.png` });
  const pwOrder = await orderOnPage();
  await site.getByLabel('Mobile number you ordered with').fill(PW);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'PortWallet (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  const pwSale = await saleOf(pwOrder);
  expect(pwSale.payment_status).toBe('paid');
  expect((await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1 ORDER BY created_at", [pwSale.id])).map((a) => a.status)).toEqual(['CANCELLED', 'PAID']);
  // PortWallet's IPN names only its invoice: the shop's attempt was still found
  const [pwLog] = await db.rows("SELECT count(*)::int AS n, bool_or(verified) AS verified FROM payment_webhook_logs WHERE gateway = 'PORTWALLET' AND attempt_id IN (SELECT id FROM payment_attempts WHERE sale_id = $1)", [pwSale.id]);
  expect(pwLog.n).toBeGreaterThanOrEqual(1);
  expect(pwLog.verified).toBe(true);

  // EPS: the customer cancels (the return says Cancel), then pays; nothing arrives from EPS but the return
  const EP = `0170${tail}4`;
  await fillCheckout(EP, /^EPS/);
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'EPS (mock)' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay2-eps-page-desktop.png` });
  await site.getByRole('button', { name: 'Cancel' }).click();
  await expect(site.getByRole('heading', { name: 'Payment cancelled' })).toBeVisible();
  const epOrder = await orderOnPage();
  await site.getByLabel('Mobile number you ordered with').fill(EP);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'EPS (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  const epSale = await saleOf(epOrder);
  expect(epSale.payment_status).toBe('paid');
  expect((await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1 ORDER BY created_at", [epSale.id])).map((a) => a.status)).toEqual(['CANCELLED', 'PAID']);

  // PayStation: Cancel (the return says canceled, the attempt is closed as cancelled), then pay on a new attempt; its notice arrives before the browser
  const PS = `0175${tail}6`;
  await fillCheckout(PS, /^PayStation/);
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay3-checkout-desktop.png`, fullPage: true });
  await site.getByRole('button', { name: /Place order/ }).click();
  await expect(site.getByRole('heading', { name: 'PayStation (mock)' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay3-paystation-page-desktop.png` });
  await site.getByRole('button', { name: 'Cancel' }).click();
  await expect(site.getByRole('heading', { name: 'Payment cancelled' })).toBeVisible();
  const psOrder = await orderOnPage();
  expect((await saleOf(psOrder)).payment_status).toBe('due');
  await site.getByLabel('Mobile number you ordered with').fill(PS);
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'PayStation (mock)' })).toBeVisible();
  await site.getByRole('button', { name: 'Pay now' }).click();
  await expect(site.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  if (SHOTS) await site.screenshot({ path: `${SHOTS}/pay3-received-desktop.png` });
  const psSale = await saleOf(psOrder);
  expect(psSale.payment_status).toBe('paid');
  expect(Number(psSale.received_amount)).toBe(1330);
  // The cancel was only the browser's word and PayStation's record still read unpaid, so that attempt stays open (provisional, as aamarPay's)
  expect((await db.rows("SELECT status FROM payment_attempts WHERE sale_id = $1 ORDER BY created_at", [psSale.id])).map((a) => a.status)).toEqual(['REDIRECTED', 'PAID']);
  expect(await db.rows("SELECT payment_method, reference FROM sale_payments WHERE sale_id = $1", [psSale.id])).toEqual([expect.objectContaining({ payment_method: 'ONLINE_GATEWAY', reference: expect.stringMatching(/^PayStation PS/) })]);
  const [psLog] = await db.rows("SELECT count(*)::int AS n, bool_or(verified) AS verified FROM payment_webhook_logs WHERE gateway = 'PAYSTATION' AND attempt_id IN (SELECT id FROM payment_attempts WHERE sale_id = $1)", [psSale.id]);
  expect(psLog).toMatchObject({ n: 1, verified: true });
  // PayStation documents no refund call: Returns offers none
  const shipOutLater = async (saleId: number) => {
    await api.patch(`/consumer/sales/online-orders/${saleId}/status`, { status: 'CONFIRMED' });
    await api.patch(`/consumer/sales/online-orders/${saleId}/status`, { status: 'OUT_FOR_DELIVERY' });
    const detail = await api.get(`/consumer/sales/${saleId}`);
    const line = detail.items[0];
    const batch = (await db.rows('SELECT batch_id FROM sale_item_batches WHERE sale_item_id = $1 LIMIT 1', [line.id]))[0];
    return { line, batch };
  };
  const ps = await shipOutLater(psSale.id);
  await expect(
    api.post('/consumer/returns', {
      original_sale_id: psSale.id, branch_id: online.id, reason: 'Defective',
      items: [{ sale_item_id: ps.line.id, variant_id: variant.id, batch_id: ps.batch.batch_id, quantity: 1 }],
      payments: [{ payment_method: 'ONLINE_GATEWAY', amount: 1250 }],
    }),
  ).rejects.toThrow(/can refund it/);

  // ---- The shop sees the money in Online Orders; PortWallet refunds through Returns and stays pending; aamarPay offers no refund
  await page.goto(`${CONSUMER}/online-orders`);
  await page.getByRole('row').filter({ hasText: pwOrder }).getByRole('button', { name: 'Payment' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: `Payment for ${pwOrder}` });
  await expect(dialog.getByText(/PortWallet \(Sandbox\): ৳1330.00, paid/)).toBeVisible();
  await expect(dialog.getByText(/PortWallet \(Sandbox\): ৳1330.00, cancelled/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pay2-pos-order-desktop.png`, animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  const shipOut = async (saleId: number) => {
    await api.patch(`/consumer/sales/online-orders/${saleId}/status`, { status: 'CONFIRMED' });
    await api.patch(`/consumer/sales/online-orders/${saleId}/status`, { status: 'OUT_FOR_DELIVERY' });
    const detail = await api.get(`/consumer/sales/${saleId}`);
    const line = detail.items[0];
    const batch = (await db.rows('SELECT batch_id FROM sale_item_batches WHERE sale_item_id = $1 LIMIT 1', [line.id]))[0];
    return { line, batch };
  };
  const pw = await shipOut(pwSale.id);
  const refunded = await api.post('/consumer/returns', {
    original_sale_id: pwSale.id, branch_id: online.id, reason: 'Defective',
    items: [{ sale_item_id: pw.line.id, variant_id: variant.id, batch_id: pw.batch.batch_id, quantity: 1 }],
    payments: [{ payment_method: 'ONLINE_GATEWAY', amount: 1250 }],
  });
  expect(refunded.gateway_refunds).toEqual([expect.objectContaining({ status: 'PENDING' })]);
  await page.goto(`${CONSUMER}/online-orders`);
  await page.getByRole('row').filter({ hasText: pwOrder }).getByRole('button', { name: 'Payment' }).click();
  await expect(page.getByRole('dialog').getByText(/Refund ৳1250.00: started, not paid back yet/)).toBeVisible();
  const am = await shipOut(amSale.id);
  await expect(
    api.post('/consumer/returns', {
      original_sale_id: amSale.id, branch_id: online.id, reason: 'Defective',
      items: [{ sale_item_id: am.line.id, variant_id: variant.id, batch_id: am.batch.batch_id, quantity: 1 }],
      payments: [{ payment_method: 'ONLINE_GATEWAY', amount: 1250 }],
    }),
  ).rejects.toThrow(/can refund it/);

  // ---- Phone width
  if (SHOTS) {
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: VISITOR_IP });
    const small = await phoneCtx.newPage();
    await small.goto(`${SHOP}/products?q=${encodeURIComponent(name)}`);
    await small.getByRole('link', { name: new RegExp(name) }).first().click();
    await small.getByRole('button', { name: 'Add to cart' }).click();
    await small.goto(`${SHOP}/checkout`);
    await small.screenshot({ path: `${SHOTS}/pay2-checkout-phone.png`, fullPage: true });
    await small.goto(`${SHOP}/pay/result/shurjopay/pa_000000000000000000000000`);
    await small.screenshot({ path: `${SHOTS}/pay2-result-phone.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${CONSUMER}/online-store/payments`);
    await expect(page.getByRole('switch', { name: 'PortWallet on or off' })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/pay2-settings-phone.png`, fullPage: true });
    await phoneCtx.close();
  }
  // Leave the shop as found: the three gateways Off, so later journeys see only the ones they set up
  for (const slug of ['aamarpay', 'shurjopay', 'portwallet', 'eps', 'paystation']) await api.patch(`/consumer/store/payments/gateways/${slug}`, { enabled: false });
  await shopper.close();
});
