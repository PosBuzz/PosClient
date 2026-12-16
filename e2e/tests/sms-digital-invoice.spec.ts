import { test, expect } from '../support/fixtures';
import { createStock } from '../support/api';
import { CONSUMER } from '../support/env';

// Online Store step 4: the digital invoice end to end. A sale with a customer phone writes `sale.created` in its own transaction,
// the worker's relay and invoice handler send one SMS on the transactional route (mock provider), the customer opens the
// /i/<token> page and downloads the PDF, a return changes the page (and, switched on, sends an "updated" SMS), deleting the
// sale takes the page away, and when the credit runs out the next invoice is "Not sent: no balance" and costs nothing.
// The API runs with Redis off and the worker with Redis on, so the SMS is queued by the worker and sent by the worker.
// This file is named to sort after sms-core.spec.ts (J23): both journeys use the shop's message log, which J23 reads in full, so J24
// must run after it (Playwright runs files in name order on one worker).

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const phone = (n: number) => `0172${tail}${n}`;
const intl = (n: number) => `88${phone(n)}`;
const SHOTS = process.env.E2E_SHOTS;

test('[E2E-J24] digital invoice: SMS after a sale, public page and PDF, update after a return, revoked on delete, stop at zero', async ({ consumerPage: page, api, adminApi, db }, info) => {
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shop = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
  expect(shop, 'seeded tenant consumer1').toBeTruthy();
  const shopId = shop.id as number;

  // Setup through the API: transactional price ৳0.75 a part, and exactly ৳3.00 of credit (four invoices at ৳0.75)
  await adminApi.put('/admin/messaging/prices/NONMASKED_TRANSACTIONAL', { price_poisha: 50, platform_fee_poisha: 25 });
  const before = await api.get('/consumer/messaging/sms/balance');
  if (before.balancePoisha !== 0) {
    await adminApi.post(`/admin/messaging/shops/${shopId}/credits`, { kind: 'ADJUSTMENT', amount_poisha: -before.balancePoisha, note: `e2e J24 reset ${STAMP}` });
  }
  await adminApi.post(`/admin/messaging/shops/${shopId}/credits`, { kind: 'TOPUP', amount_poisha: 300, reference: `e2e-j24-${STAMP}` });
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(300);

  await api.patch('/consumer/messaging/invoice/settings', { enabled: null, channel: 'SMS', exclude_walk_in: false, disabled_branch_ids: [], template: null, send_on_return: false });

  // 1. The shop's Digital invoice screen: own text with a live cost, and updates after a return switched on
  await page.goto(`${CONSUMER}/messaging/invoice`);
  await expect(page.getByText('Customers get their invoice by message right after a sale.')).toBeVisible();
  const text = page.getByLabel('Invoice message');
  await text.fill('{shop}: invoice {number}, thank you. {link}');
  await expect(page.getByText(/Cost per invoice: ৳0\.75 \(1 part × ৳0\.75\)/)).toBeVisible();
  await page.getByRole('switch', { name: 'Send an updated invoice after a return or exchange' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Digital invoice settings saved.')).toBeVisible();
  const saved = await api.get('/consumer/messaging/invoice/settings');
  expect(saved).toMatchObject({ template: '{shop}: invoice {number}, thank you. {link}', send_on_return: true, enabled: null, channel: 'SMS' });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/invoice-settings.png`, fullPage: true });

  // 2. A sale of two pieces to a customer with a phone
  const { variant, batch, branch } = await createStock(api, `E2E ${info.title} ${STAMP}`, { quantity: 10 });
  const customer = await api.post('/consumer/customers', { name: `Invoice Ann ${tail}`, phone: phone(1), customer_type: 'individual' });
  const sell = (customerId: number) =>
    api.post('/consumer/sales', {
      branch_id: branch.id, customer_id: customerId, payment_status: 'paid', received_amount: 210,
      payments: [{ payment_method: 'CASH', amount: 210 }],
      items: [{ variant_id: variant.id, batch_id: batch.id, quantity: 2, unit_price: 100, tax_amount: 10, line_total: 210 }],
    });
  const sale = await sell(customer.id);
  const key = `invoice:${sale.id}:sms`;

  // 3. The worker sends one SMS on the transactional route, within seconds, and charges ৳0.75
  await expect
    .poll(async () => (await db.rows('SELECT status FROM sms_messages WHERE idempotency_key = $1', [key]))[0]?.status, { timeout: 30000 })
    .toBe('SENT');
  const [message] = await db.rows('SELECT body, to_number, transaction_type, purpose, charged_poisha FROM sms_messages WHERE idempotency_key = $1', [key]);
  expect(message).toMatchObject({ to_number: intl(1), transaction_type: 'T', purpose: 'invoice' });
  expect(Number(message.charged_poisha)).toBe(75);
  expect(message.body).toContain(`invoice ${sale.sale_number}, thank you.`);
  const link = /https?:\/\/\S+\/i\/[0-9A-Za-z]{22,}/.exec(message.body)?.[0];
  expect(link, 'the SMS carries the invoice link').toBeTruthy();
  expect(link!.split('/i/')[1]).not.toBe(String(sale.id));
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(225);
  // exactly one outbox event, published
  const events = await db.rows("SELECT status FROM outbox_events WHERE idempotency_key = $1", [`sale.created:${sale.id}`]);
  expect(events).toEqual([{ status: 'PUBLISHED' }]);

  // 4. The customer opens the page (no sign-in): branding, items, paid, the PDF link; and downloads the PDF
  const customerPage = await page.context().browser()!.newPage({ viewport: { width: 390, height: 844 } });
  await customerPage.goto(link!);
  await expect(customerPage.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(customerPage.getByText(sale.sale_number)).toBeVisible();
  await expect(customerPage.locator('.badge.paid')).toBeVisible();
  await expect(customerPage.getByText('Returns and exchanges')).toHaveCount(0);
  expect(await customerPage.locator('meta[name=robots]').getAttribute('content')).toContain('noindex');
  if (SHOTS) await customerPage.screenshot({ path: `${SHOTS}/invoice-page-phone.png`, fullPage: true });
  const pdfHref = await customerPage.getByRole('link', { name: 'Download PDF' }).getAttribute('href');
  const pdf = await customerPage.request.get(new URL(pdfHref!, link!).toString());
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.headers()['x-robots-tag']).toContain('noindex');

  // 5. A return of one piece: the page updates, and the updated-invoice SMS goes out (৳0.75 more)
  const [{ id: itemId }] = await db.rows('SELECT id FROM sale_items WHERE sale_id = $1', [sale.id]);
  await api.post('/consumer/returns', {
    original_sale_id: sale.id, branch_id: branch.id, reason: 'e2e',
    items: [{ sale_item_id: itemId, variant_id: variant.id, batch_id: batch.id, quantity: 1 }],
    payments: [{ payment_method: 'CASH', amount: 105 }],
  });
  await customerPage.reload();
  await expect(customerPage.getByText('Returns and exchanges')).toBeVisible();
  await expect(customerPage.getByText('1 returned')).toBeVisible();
  if (SHOTS) await customerPage.screenshot({ path: `${SHOTS}/invoice-page-after-return.png`, fullPage: true });
  await expect
    .poll(async () => (await db.rows("SELECT status, body FROM sms_messages WHERE consumer_id = $1 AND idempotency_key LIKE $2", [shopId, `invoice:${sale.id}:return:%`]))[0]?.status, { timeout: 30000 })
    .toBe('SENT');
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(150);

  // 6. Deleting a sale takes its invoice away: page, PDF and JSON all say so (a sale with a return cannot be deleted, so this is a
  //    second sale, whose invoice goes out while ৳1.50 is left)
  const buyer = await api.post('/consumer/customers', { name: `Invoice Cy ${tail}`, phone: phone(2), customer_type: 'individual' });
  const doomed = await sell(buyer.id);
  await expect
    .poll(async () => (await db.rows('SELECT status FROM sms_messages WHERE idempotency_key = $1', [`invoice:${doomed.id}:sms`]))[0]?.status, { timeout: 30000 })
    .toBe('SENT');
  const [{ token: doomedToken }] = await db.rows('SELECT token FROM invoice_links WHERE sale_id = $1', [doomed.id]);
  const doomedLink = new URL(`/i/${doomedToken}`, link!).toString();
  expect((await customerPage.goto(doomedLink))?.status()).toBe(200);
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(75);
  await api.json('DELETE', `/consumer/sales/${doomed.id}`, { reason: 'e2e J24' });
  const gone = await customerPage.goto(doomedLink);
  expect(gone?.status()).toBe(404);
  await expect(customerPage.getByText('This invoice is no longer available')).toBeVisible();
  expect((await customerPage.request.get(`${doomedLink}/pdf`)).status()).toBe(404);
  expect((await customerPage.request.get(new URL(`/api/v1/public/invoices/${doomedToken}`, link!).toString())).status()).toBe(404);
  if (SHOTS) await customerPage.screenshot({ path: `${SHOTS}/invoice-page-gone.png` });

  // 7. The last invoice uses the last ৳0.75; the next sale finds ৳0.00: stop at zero, not sent, nothing charged, the log says so
  const last = await sell(customer.id);
  await expect
    .poll(async () => (await db.rows('SELECT status FROM sms_messages WHERE idempotency_key = $1', [`invoice:${last.id}:sms`]))[0]?.status, { timeout: 30000 })
    .toBe('SENT');
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(0);
  const other = await api.post('/consumer/customers', { name: `Invoice Bob ${tail}`, phone: phone(3), customer_type: 'individual' });
  await api.patch('/consumer/messaging/invoice/settings', { enabled: true });
  const second = await sell(other.id);
  await expect
    .poll(async () => (await db.rows('SELECT status, error, charged_poisha FROM sms_messages WHERE idempotency_key = $1', [`invoice:${second.id}:sms`]))[0], { timeout: 30000 })
    .toMatchObject({ status: 'NO_BALANCE', error: 'Not sent: no balance' });
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(0);
  await page.goto(`${CONSUMER}/messaging/log`);
  await expect(page.getByText('Not sent: no balance').first()).toBeVisible();

  // 8. Resend from the sales list says the same and still charges nothing
  await page.goto(`${CONSUMER}/sales`);
  const row = page.getByRole('row').filter({ hasText: second.sale_number });
  await row.getByRole('button', { name: `Resend invoice ${second.sale_number}` }).click();
  await expect(page.getByText(/SMS not sent: no balance/)).toBeVisible();
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(0);

  // 9. Switching invoices off sends nothing at all, not even a "no balance" row
  await api.patch('/consumer/messaging/invoice/settings', { enabled: false });
  const third = await sell(customer.id);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  expect(await db.rows('SELECT 1 FROM sms_messages WHERE idempotency_key = $1', [`invoice:${third.id}:sms`])).toHaveLength(0);
  await api.patch('/consumer/messaging/invoice/settings', { enabled: null, template: null, send_on_return: false });
  await customerPage.close();
});
