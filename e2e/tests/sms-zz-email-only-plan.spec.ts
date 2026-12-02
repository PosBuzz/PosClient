import { test, expect } from '../support/fixtures';
import { CONSUMER } from '../support/env';

// D-130 follow-up, journey J36: a shop whose plan has email messaging and campaigns but no SMS reaches Messaging > Campaigns (and the
// pages beside it), makes an email campaign (the form starts as email, SMS is not offered) and sends it; the SMS pages are not offered.
// SMS is switched off for the seeded shop with a feature override that this test always removes. Mail goes to Mailpit.
// Named to sort after the SMS journeys. Screenshots go to E2E_SHOTS when it is set (never into git).
const SHOTS = process.env.E2E_SHOTS;
const STAMP = Date.now();
const MAILPIT = 'http://localhost:58025/api/v1';

async function mailsTo(address: string): Promise<number> {
  const response = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:${address}`)}`);
  expect(response.ok).toBe(true);
  return (((await response.json()) as { messages?: unknown[] }).messages ?? []).length;
}

test('[E2E-J36] an email-only plan reaches Campaigns, makes and sends an email campaign, and is not offered the SMS pages', async ({ consumerPage: page, api, adminApi }) => {
  test.setTimeout(180_000);
  const consumers = await adminApi.get('/admin/consumers?search=consumer1');
  const shop = (Array.isArray(consumers) ? consumers : consumers.data).find((c: any) => c.subdomain === 'consumer1');
  expect(shop, 'seeded tenant consumer1').toBeTruthy();
  const shopId = shop.id as number;
  const address = `j36-${STAMP}@example.com`;
  await api.post('/consumer/customers', { name: `J36 Customer ${STAMP}`, phone: `0173${String(STAMP).slice(-7)}`, email: address, customer_type: 'individual' });

  await adminApi.put(`/admin/consumers/${shopId}/feature-overrides/messaging.sms`, { enabled: false });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${CONSUMER}/`);
    const features = await api.get('/consumer/features');
    expect(features.features.map((f: { key: string }) => f.key)).not.toContain('messaging.sms');
    expect(features.features.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['messaging.email', 'campaigns']));

    // The Messaging menu is there with the campaign pages and Templates; the SMS-only pages are not
    await page.getByRole('menuitem', { name: /Messaging$/ }).click();
    for (const name of ['Campaigns', 'Audiences', 'Automations', 'Promo codes', 'Campaign results', 'Templates']) {
      await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Credit', 'Send SMS', 'Message log', 'Sender IDs', 'Messaging settings']) {
      await expect(page.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
    }
    await page.getByRole('menuitem', { name: 'Campaigns', exact: true }).click();
    await expect(page).toHaveURL(`${CONSUMER}/messaging/campaigns`);
    await expect(page.getByRole('button', { name: /New campaign/ })).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/email-only-campaigns-desktop.png`, fullPage: true });
    await page.goto(`${CONSUMER}/messaging/templates`);
    await expect(page).toHaveURL(`${CONSUMER}/messaging/templates`);
    await expect(page.getByRole('heading', { name: /Templates/ }).first()).toBeVisible();

    // A new campaign starts as email: SMS is shown as not in the plan, there is a subject and no sender ID
    const refused: string[] = [];
    page.on('response', (r) => {
      if (r.url().includes('/api/v1/consumer/') && [401, 403].includes(r.status())) refused.push(`${r.status()} ${r.url()}`);
    });
    await page.goto(`${CONSUMER}/messaging/campaigns/new`);
    await expect(page.getByRole('radio', { name: 'SMS (not in your plan)' })).toBeDisabled();
    await expect(page.getByLabel('Subject')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Send from' })).toHaveCount(0);
    await page.getByLabel('Campaign name').fill(`J36 mail ${STAMP}`);
    await page.getByLabel('Subject').fill(`J36 hello ${STAMP}`);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello {customer_name}, come in this week.');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/email-only-campaign-new-desktop.png`, fullPage: true });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Campaign saved')).toBeVisible();
    await expect(page).toHaveURL(/\/messaging\/campaigns\/\d+$/);
    const campaignId = Number(page.url().split('/').pop());
    expect((await api.get(`/consumer/campaigns/${campaignId}`)).channel).toBe('EMAIL');

    // Send it: the email reaches the customer, nothing is charged
    const before = await mailsTo(address);
    await page.getByRole('button', { name: 'Send now' }).click();
    await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
    await expect.poll(async () => (await api.get(`/consumer/campaigns/${campaignId}`)).status, { timeout: 30_000 }).toBe('COMPLETED');
    await expect.poll(() => mailsTo(address), { timeout: 30_000 }).toBeGreaterThan(before);
    expect(refused, 'no consumer call refused for the plan').toEqual([]);
    await page.reload();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/email-only-campaign-sent-desktop.png`, fullPage: true });

    // A phone
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${CONSUMER}/messaging/campaigns`);
    await expect(page.getByRole('button', { name: /New campaign/ })).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/email-only-campaigns-phone.png`, fullPage: true });
    await page.goto(`${CONSUMER}/messaging/campaigns/new`);
    await expect(page.getByLabel('Subject')).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/email-only-campaign-new-phone.png`, fullPage: true });
    // The SMS pages stay closed: a person who opens one is sent home
    await page.goto(`${CONSUMER}/messaging/send`);
    await expect(page).toHaveURL(`${CONSUMER}/`);
  } finally {
    await adminApi.delete(`/admin/consumers/${shopId}/feature-overrides/messaging.sms`);
  }
  expect((await api.get('/consumer/features')).features.map((f: { key: string }) => f.key)).toContain('messaging.sms');
});
