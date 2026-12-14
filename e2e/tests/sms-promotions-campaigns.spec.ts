import { test, expect } from '../support/fixtures';
import { API, CONSUMER } from '../support/env';

// Online Store step 7, journey J25: a campaign end to end against the mock SMS provider (Redis is off in the e2e API, so a run is
// processed right after it is sent). The shop builds an audience from a pasted list, writes a Bangla message, sees the audience and
// the cost, is stopped when the balance is short, tops up, sends, reads the results and the message log, and a customer stops the
// messages with the unsubscribe link in the text. Nothing leaves the machine.
// The file name sorts after sms-core (J23) and sms-digital-invoice (J24) on purpose: they count the shop's sent messages in the log.

const STAMP = Date.now();
const tail = String(STAMP).slice(-5);
const phone = (n: number) => `0172${tail}${n}0`;

test('[E2E-J25] Campaign: audience from a list, cost preview, stop when short, send, results, unsubscribe link', async ({ consumerPage: page, api, adminApi, db }) => {
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shop = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
  expect(shop, 'seeded tenant consumer1').toBeTruthy();
  const shopId = shop.id as number;

  // Known price (৳0.75 a part) and an empty balance, whatever earlier runs left behind
  await adminApi.put('/admin/messaging/prices/NONMASKED_PROMOTIONAL', { price_poisha: 50, platform_fee_poisha: 25 });
  const before = await api.get('/consumer/messaging/sms/balance');
  if (before.balancePoisha !== 0) {
    await adminApi.post(`/admin/messaging/shops/${shopId}/credits`, { kind: 'ADJUSTMENT', amount_poisha: -before.balancePoisha, note: `e2e J25 reset ${STAMP}` });
  }
  const numbers = [phone(1), phone(2)];
  for (const [i, n] of numbers.entries()) {
    await api.post('/consumer/customers', { name: `J25 Customer ${i + 1}`, phone: n, customer_type: 'individual' });
  }

  // 1. An audience from a pasted list (with the consent box)
  await page.goto(`${CONSUMER}/messaging/audiences`);
  await page.getByRole('button', { name: 'New audience' }).click();
  await page.getByLabel('Audience name').fill(`J25 list ${STAMP}`);
  await page.getByLabel('A list of numbers').check();
  await page.getByLabel('Mobile numbers').fill(numbers.join('\n'));
  await page.getByText('The people on this list agreed to receive my messages').click();
  await expect(page.getByText('2 people can get a message')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Audience saved')).toBeVisible();
  await expect(page.getByRole('cell', { name: `J25 list ${STAMP}` })).toBeVisible();

  // 2. A campaign: the audience, the cost (2 × ৳0.75), and no balance yet
  await page.goto(`${CONSUMER}/messaging/campaigns/new`);
  await page.getByRole('combobox', { name: 'Audience' }).click();
  await page.locator('.ant-select-item-option').filter({ hasText: `J25 list ${STAMP}` }).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('ঈদ অফার {customer_name}: {unsubscribe_link}');
  await expect(page.getByText('You need ৳1.50 more.')).toBeVisible();
  // The name goes in last and is checked: typed straight after the page opened it was once lost (Save stayed disabled for 90 s)
  await page.getByLabel('Campaign name').fill(`J25 campaign ${STAMP}`);
  await expect(page.getByLabel('Campaign name')).toHaveValue(`J25 campaign ${STAMP}`);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Campaign saved')).toBeVisible();
  await expect(page).toHaveURL(/\/messaging\/campaigns\/\d+$/);
  await expect(page.getByRole('button', { name: 'Send now' })).toBeDisabled();
  await expect(page.getByText('You cannot send until the balance covers the cost.')).toBeVisible();

  // 3. The server refuses it too, and charges nothing
  const campaignId = Number(page.url().split('/').pop());
  const blocked = await page.request.post(`${API}/consumer/campaigns/${campaignId}/send`, { headers: await csrfHeaders(page) });
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).message).toContain('Not enough balance. You need ৳1.50 more.');
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(0);

  // 4. A super-admin tops up ৳2.00; the screen shows the cost is covered, and the campaign is sent
  await adminApi.post(`/admin/messaging/shops/${shopId}/credits`, { kind: 'TOPUP', amount_poisha: 200, reference: `e2e-j25-${STAMP}` });
  await page.reload();
  await expect(page.getByText('You need ৳1.50 more.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
  await expect.poll(async () => (await api.get(`/consumer/campaigns/${campaignId}`)).status, { timeout: 30_000 }).toBe('COMPLETED');

  // 5. Results: two sent, ৳1.50 charged; the log has both, in Bangla, with their own links
  await page.reload();
  await expect(page.getByText('Results')).toBeVisible();
  const report = await api.get(`/consumer/campaigns/${campaignId}/report`);
  expect(report).toMatchObject({ recipients: 2, sent: 2, cost_poisha: 150 });
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(50);
  const rows = await db.rows(
    "SELECT to_number, body, status, transaction_type FROM sms_messages WHERE consumer_id = $1 AND purpose = 'campaign' AND to_number = ANY($2) ORDER BY to_number",
    [shopId, numbers.map((n) => `88${n}`)],
  );
  expect(rows.map((r: any) => [r.status, r.transaction_type])).toEqual([['SENT', 'P'], ['SENT', 'P']]);
  expect(rows[0].body).toContain('ঈদ অফার J25 Customer 1');
  const link = /(https?:\/\/\S+\/c\/[0-9A-Za-z]+)/.exec(rows[0].body)?.[1];
  expect(link, 'the message carries an unsubscribe link').toBeTruthy();
  await page.goto(`${CONSUMER}/messaging/campaigns`);
  await expect(page.getByRole('row', { name: new RegExp(`J25 campaign ${STAMP}.*Done`) })).toBeVisible();

  // 6. The customer opens the link: nothing changes until the button is pressed, then the shop's opt-out list has the number
  const publicPage = await page.context().newPage();
  const url = (link as string).replace(/^https?:\/\/[^/]+/, new URL(API).origin);
  await publicPage.goto(url);
  await expect(publicPage.getByRole('button', { name: 'Yes, stop messages' })).toBeVisible();
  let [{ n }] = await db.rows('SELECT count(*)::int AS n FROM sms_opt_outs WHERE consumer_id = $1 AND phone = $2', [shopId, `88${numbers[0]}`]);
  expect(n).toBe(0);
  await publicPage.getByRole('button', { name: 'Yes, stop messages' }).click();
  await expect(publicPage.getByText('You will not receive promotional SMS')).toBeVisible();
  [{ n }] = await db.rows("SELECT count(*)::int AS n FROM sms_opt_outs WHERE consumer_id = $1 AND phone = $2 AND source = 'UNSUBSCRIBE_LINK'", [shopId, `88${numbers[0]}`]);
  expect(n).toBe(1);
  await publicPage.close();
});

/** The CSRF headers the app's own calls carry, for a direct request from the test */
async function csrfHeaders(page: import('@playwright/test').Page) {
  const response = await page.request.get(`${API}/auth/csrf-token`, { headers: { Origin: CONSUMER } });
  const body = await response.json();
  return { 'x-csrf-token': body.csrfToken, Origin: CONSUMER };
}
