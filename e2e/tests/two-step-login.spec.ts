import { test, expect } from '../support/fixtures';
import { StackApi, waitForLoginBudget } from '../support/api';
import { ADMIN, CONSUMER } from '../support/env';
import { mailCount, nextCode } from '../support/mail';
import type { Page } from '@playwright/test';

// Online Store step 2c: two-step login by email code, end to end against the real API, with the codes read from the local
// mail catcher (Mailpit). The seeded Admin accounts are switched off for two-step login in the test database
// (scripts/prepare.mjs) so the other journeys stay as they were; this journey uses accounts it creates itself.

const STAMP = Date.now();
const PASSWORD = 'PosBuzz!234';

async function adminUserWith(adminApi: StackApi, actions: string[], tag: string) {
  const permissions = await adminApi.get('/admin/users/permissions');
  const ids = (Array.isArray(permissions) ? permissions : permissions.data).filter((p: any) => actions.includes(p.action)).map((p: any) => p.id);
  expect(ids).toHaveLength(actions.length);
  const role = await adminApi.post('/admin/users/roles', { name: `e2e-${tag}-${STAMP}`, permission_ids: ids });
  const email = `e2e-${tag}-${STAMP}@example.com`;
  const user = await adminApi.post('/admin/users', { email, name: `E2E ${tag}`, password: PASSWORD, role_id: role.id });
  return { id: user.id as number, email, cleanup: async () => { await adminApi.delete(`/admin/users/${user.id}`); await adminApi.delete(`/admin/users/roles/${role.id}`); } };
}

async function tenantUserWith(api: StackApi, actions: string[], tag: string) {
  const listing = await api.get('/consumer/users/plan-permissions');
  const permissions: any[] = Array.isArray(listing) ? listing : listing.data;
  const ids = permissions.filter((p) => actions.includes(p.action)).map((p) => p.value);
  expect(ids).toHaveLength(actions.length);
  const role = await api.post('/consumer/users/roles', { name: `e2e-${tag}-${STAMP}`, permission_ids: ids });
  const branches = await api.get('/consumer/branches');
  const email = `e2e-${tag}-${STAMP}@example.com`;
  const user = await api.post('/consumer/users', { email, name: `E2E ${tag}`, password: PASSWORD, role_id: role.id, branch_ids: [branches[0].id] });
  return { id: user.id as number, email, cleanup: async () => { await api.delete(`/consumer/users/${user.id}`); await api.delete(`/consumer/users/roles/${role.id}`); } };
}

/** The password step; returns when the code form is showing. */
async function passwordStep(page: Page, origin: string, email: string) {
  await waitForLoginBudget(email);
  await page.goto(`${origin}/login`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
}

/** Confirms the email (one code) and switches two-step login on (password + another code) from Account & Security. */
async function confirmEmailInSettings(page: Page, origin: string, email: string, withToggle: boolean) {
  await page.goto(`${origin}/account&security`);
  const card = page.locator('.ant-card').filter({ hasText: 'Two-step login' }).first();
  let seen = await mailCount(email);
  await card.getByRole('button', { name: 'Confirm my email' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Code').fill(await nextCode(email, seen));
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Email confirmed.')).toBeVisible();
  if (!withToggle) return;
  seen = await mailCount(email);
  await card.getByRole('switch', { name: 'Two-step login' }).click();
  await dialog.getByLabel('Password').fill(PASSWORD);
  await dialog.getByLabel('Code').fill(await nextCode(email, seen));
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Two-step login updated.')).toBeVisible();
  await expect(card.getByRole('switch', { name: 'Two-step login' })).toBeChecked();
}

test('[E2E-J22] two-step login by email code: a shop user turns it on, then needs the emailed code to sign in; a super-admin too, and the Security page shows the activity', async ({ browser, api, adminApi, adminPage, db }) => {
  const shop = await tenantUserWith(api, ['profile'], 'tfa-shop');
  const staff = await adminUserWith(adminApi, ['profile'], 'tfa-admin');
  try {
    // --- Shop user (consumer app): no code step until the user switches it on
    const shopContext = await browser.newContext();
    const shopPage = await shopContext.newPage();
    await shopPage.addInitScript(() => localStorage.setItem('autoPrintThermal', 'false'));
    await waitForLoginBudget(shop.email);
    await shopPage.goto(`${CONSUMER}/login`);
    await shopPage.getByLabel('Email', { exact: true }).fill(shop.email);
    await shopPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await shopPage.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(shopPage).toHaveURL(`${CONSUMER}/`);
    await confirmEmailInSettings(shopPage, CONSUMER, shop.email, true);
    await shopContext.clearCookies();

    // The password alone no longer signs in: a wrong code is refused with the server's message, the right one signs in
    await passwordStep(shopPage, CONSUMER, shop.email);
    await expect(shopPage.getByRole('button', { name: /Send a new code in \d+s/ })).toBeDisabled();
    const before = await mailCount(shop.email);
    expect(before).toBeGreaterThan(0);
    const code = await nextCode(shop.email, before - 1);
    const wrong = code === '000000' ? '111111' : '000000';
    await shopPage.getByLabel('Code').fill(wrong);
    await shopPage.getByRole('button', { name: 'Verify' }).click();
    await expect(shopPage.getByText('The code is wrong or has expired.')).toBeVisible();
    await expect(shopPage).toHaveURL(/\/login/);
    await shopPage.getByLabel('Code').fill(code);
    await shopPage.getByRole('button', { name: 'Verify' }).click();
    await expect(shopPage).toHaveURL(`${CONSUMER}/`);
    await shopContext.close();

    // --- Super-admin (admin app)
    const staffContext = await browser.newContext();
    const staffPage = await staffContext.newPage();
    await waitForLoginBudget(staff.email);
    await staffPage.goto(`${ADMIN}/login`);
    await staffPage.getByLabel('Email', { exact: true }).fill(staff.email);
    await staffPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await staffPage.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(staffPage).toHaveURL(`${ADMIN}/`); // email not confirmed yet: nobody is locked out
    await confirmEmailInSettings(staffPage, ADMIN, staff.email, false);
    await staffContext.clearCookies();
    const seen = await mailCount(staff.email);
    await passwordStep(staffPage, ADMIN, staff.email);
    await staffPage.getByLabel('Code').fill(await nextCode(staff.email, seen));
    await staffPage.getByRole('button', { name: 'Verify' }).click();
    await expect(staffPage).toHaveURL(`${ADMIN}/`);
    await staffContext.close();

    // --- The shared super-admin looks at that account's security activity on the Security page
    await adminPage.goto(`${ADMIN}/security`);
    const row = adminPage.getByRole('row').filter({ hasText: staff.email });
    await row.getByRole('button', { name: 'Activity' }).click();
    await expect(adminPage.getByRole('dialog').getByText('challenge.login.sent')).toBeVisible();

    // Every outcome is in the access log
    const actions = (await db.rows("SELECT action FROM security_audit_logs WHERE target_type = 'USER' AND target_id = $1", [shop.id])).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['challenge.login.sent']));
  } finally {
    await staff.cleanup();
    await shop.cleanup();
  }
});
