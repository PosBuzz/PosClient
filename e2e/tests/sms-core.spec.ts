import pg from 'pg';
import { test, expect } from '../support/fixtures';
import { ADMIN, CONSUMER, stackEnv } from '../support/env';

// Online Store step 3c: the SMS core end to end against the mock provider (SMS_PROVIDER defaults to `mock` outside production, and
// with Redis off in the API the send runs inline). Top-up by a super-admin, a shop sends, the log, the delivery report settles,
// the low-balance banner, and the stop at zero ("Not sent: no balance"). Nothing leaves the machine.
// The PLAN calls this journey J13, but J13 is already taken by the "selling more than the stock" journey, so it is J23.

const STAMP = Date.now();
const tail = String(STAMP).slice(-6);
const phone = (n: number) => `0171${tail}${n}`;

async function setDeliveryDue(shopId: number) {
  const client = new pg.Client({ connectionString: stackEnv.DATABASE_URL });
  await client.connect();
  try {
    // The poll first looks about 5 minutes after sending; the test brings that forward instead of waiting
    await client.query("UPDATE sms_messages SET dlr_next_at = now() - interval '1 minute' WHERE consumer_id = $1 AND status = 'SENT' AND delivery_status IS NULL", [shopId]);
  } finally {
    await client.end();
  }
}

test('[E2E-J23] SMS credit: top-up, send, log, delivery report, low balance and the stop at zero', async ({ consumerPage: page, adminPage, api, adminApi, db }) => {
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shop = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
  expect(shop, 'seeded tenant consumer1').toBeTruthy();
  const shopId = shop.id as number;

  // Setup through the API: one known price (৳0.75 a part) and an empty balance, whatever earlier runs left behind
  await adminApi.put('/admin/messaging/prices/NONMASKED_PROMOTIONAL', { price_poisha: 50, platform_fee_poisha: 25 });
  const before = await api.get('/consumer/messaging/sms/balance');
  if (before.balancePoisha !== 0) {
    await adminApi.post(`/admin/messaging/shops/${shopId}/credits`, { kind: 'ADJUSTMENT', amount_poisha: -before.balancePoisha, note: `e2e J23 reset ${STAMP}` });
  }

  // 1. Super-admin tops the shop up by ৳2.00 in the admin app
  await adminPage.goto(`${ADMIN}/messaging`);
  await adminPage.getByRole('combobox', { name: 'Shop' }).click();
  await adminPage.locator('.ant-select-item-option').filter({ hasText: `(#${shopId})` }).click();
  await adminPage.getByLabel('Amount (৳)').fill('2');
  await adminPage.getByLabel('Payment reference').fill(`e2e-${STAMP}`);
  await adminPage.getByRole('button', { name: 'Apply' }).click();
  await expect(adminPage.getByText('Done. New balance ৳2.00.')).toBeVisible();
  await expect(adminPage.getByRole('cell', { name: `e2e-${STAMP}`, exact: true })).toBeVisible();

  // 2. The shop sets its low-balance alert to ৳1.00
  await page.goto(`${CONSUMER}/messaging/settings`);
  const alert = page.getByLabel('Alert me below (৳)');
  await expect(alert).toBeVisible();
  await alert.fill('1');
  await page.getByRole('button', { name: 'Save alert' }).click();
  await expect(page.getByText('Low-balance alert saved.')).toBeVisible();

  // 3. Two messages go out; the cost preview shows ৳0.75 for one part
  const send = async (to: string, text: string) => {
    await page.goto(`${CONSUMER}/messaging/send`);
    await page.getByLabel('Phone number').fill(to);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await expect(page.getByText(/Cost: ৳0\.75 \(1 part × ৳0\.75\)/)).toBeVisible();
    await page.getByRole('button', { name: 'Send' }).click();
  };
  await send(phone(1), `J23 first ${STAMP}`);
  await expect(page.getByText(/Message queued/)).toBeVisible();
  await send(phone(2), `J23 second ${STAMP}`);
  await expect(page.getByText(/Message queued/)).toBeVisible();

  // 4. ৳0.50 is left, below the ৳1.00 alert: the banner shows on the credit page
  await page.goto(`${CONSUMER}/messaging`);
  await expect(page.getByText(/credit is low: ৳0\.50 left/)).toBeVisible();
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(50);

  // 5. A third message needs ৳0.75: not sent, nothing charged, and the text says how much is missing
  await send(phone(3), `J23 third ${STAMP}`);
  await expect(page.getByText('Not sent: no balance. You need ৳0.25 more.')).toBeVisible();
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(50);

  // 6. The log: two sent, one not sent for no balance
  await page.goto(`${CONSUMER}/messaging/log`);
  await expect(page.getByText('Not sent: no balance')).toBeVisible();
  await expect(page.getByText('Sent', { exact: true })).toHaveCount(2);

  // 7. The delivery report settles both messages as delivered without moving any money
  await setDeliveryDue(shopId);
  await adminPage.getByRole('tab', { name: 'Controls' }).click();
  await adminPage.getByRole('button', { name: 'Run a delivery-report round' }).click();
  await expect(adminPage.getByText(/Delivery round: \d+ checked, \d+ delivered/)).toBeVisible();
  await page.reload();
  await expect(page.getByText('Delivered', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Not sent: no balance')).toBeVisible();

  const rows = await db.rows(
    'SELECT to_number, status, delivery_status, charged_poisha FROM sms_messages WHERE consumer_id = $1 AND to_number LIKE $2 ORDER BY to_number',
    [shopId, `88${phone(0).slice(0, -1)}%`],
  );
  expect(rows.map((r: any) => [r.status, r.delivery_status, Number(r.charged_poisha ?? 0)])).toEqual([
    ['SENT', 'DELIVERED', 75],
    ['SENT', 'DELIVERED', 75],
    ['NO_BALANCE', null, 0],
  ]);
  expect((await api.get('/consumer/messaging/sms/balance')).balancePoisha).toBe(50);
});
