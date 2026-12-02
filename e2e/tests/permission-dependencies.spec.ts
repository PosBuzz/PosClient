import { test, expect } from '../support/fixtures';
import { CONSUMER, ADMIN } from '../support/env';

// D-130: the role maker (consumer, Roles) and the plan maker (admin, Plans) show what a permission needs and why, refuse a save
// with a missing requirement (the same sentence the server answers with), and offer one click to add what is needed.
// Screenshots go to E2E_SHOTS when it is set (never into git).
const SHOTS = process.env.E2E_SHOTS;
const STAMP = String(Date.now()).slice(-7);

test('[E2E-J33] role maker: a permission without what it needs is flagged with the reason, the save is blocked, one click adds it, and unticking says who is affected', async ({ consumerPage: page, api }) => {
  test.setTimeout(150_000);
  const name = `E2E Refunder ${STAMP}`;
  await page.goto(`${CONSUMER}/roles`);
  await page.getByRole('button', { name: /Add New/ }).click();
  await page.getByLabel('Name').fill(name);

  // Ticking "Refund online payments" alone: flagged, with the reason, as text and not only colour
  await page.getByRole('checkbox', { name: 'Refund online payments' }).check();
  const alert = page.getByTestId('missing-requirements');
  await expect(alert).toContainText('"Refund online payments" needs "View online payments": Seeing refund buttons needs permission to see payments');
  await expect(page.getByRole('list', { name: 'What Refund online payments needs' })).toContainText('Missing');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/role-maker-missing-desktop.png`, fullPage: true });

  // The save is blocked with the same sentence, and nothing is created
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.ant-form-item-explain-error')).toContainText('"Refund online payments" needs "View online payments"');
  const before = await api.get('/consumer/users/roles');
  expect(before.some((r: { name: string }) => r.name === name)).toBe(false);

  // One click adds what is needed (and what that needs: View Online Store)
  await page.getByRole('button', { name: 'Add required permissions' }).click();
  await expect(page.getByTestId('missing-requirements')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'View online payments' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'View Online Store' })).toBeChecked();
  await expect(page.getByRole('list', { name: 'What Refund online payments needs' })).toContainText('Included');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/role-maker-added-desktop.png`, fullPage: true });

  // Unticking "View online payments" says which permission is affected and why
  await page.getByRole('checkbox', { name: 'View online payments' }).uncheck();
  const affects = page.getByTestId('untick-affects');
  await expect(affects).toContainText('"Refund online payments" needs "View online payments"');
  await affects.getByRole('button', { name: 'Keep it ticked' }).click();
  await expect(page.getByRole('checkbox', { name: 'View online payments' })).toBeChecked();

  // Saved with everything it needs
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved Successfully')).toBeVisible();
  const after = await api.get('/consumer/users/roles');
  const role = after.find((r: { name: string }) => r.name === name);
  expect(role.permissions.map((p: { permission: { action: string } }) => p.permission.action).sort()).toEqual([
    'online_store.payments.refund',
    'online_store.payments.view',
    'online_store.view',
  ]);

  // The phone width, a fresh drawer: nothing runs off the screen, the sentence still shows
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${CONSUMER}/roles`);
  await page.getByRole('button', { name: /Add New/ }).click();
  await page.getByRole('checkbox', { name: 'Refund online payments' }).check();
  await expect(page.getByTestId('missing-requirements')).toContainText('needs "View online payments"');
  await page.getByRole('checkbox', { name: 'Refund online payments' }).scrollIntoViewIfNeeded();
  const drawerOverflow = await page.locator('.ant-drawer-content').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(drawerOverflow).toBeLessThanOrEqual(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/role-maker-missing-phone.png` });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 900 });

  // The server refuses the same thing when the editor is bypassed
  const refused = await page.request.fetch(`http://localhost:8000/api/v1/consumer/users/roles/${role.id}`, { method: 'PATCH', data: { permission_ids: [] }, failOnStatusCode: false });
  expect([400, 401, 403]).toContain(refused.status());
  await api.delete(`/consumer/users/roles/${role.id}`);
});

test('[E2E-J34] plan maker: a permission without its permission or plan feature is flagged, the save is blocked, and Add required adds both', async ({ adminPage: page, adminApi }) => {
  test.setTimeout(150_000);
  const name = `E2E Dep Plan ${STAMP}`;
  await page.goto(`${ADMIN}/plans`);
  await page.getByRole('button', { name: /Add New/ }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Price').fill('10');

  // The plan has the Campaigns feature only: "Send email campaigns" then needs View campaigns and the email feature
  await page.getByRole('switch', { name: 'Campaigns' }).click();
  await page.getByRole('checkbox', { name: 'Send email campaigns' }).check();
  const alert = page.getByTestId('missing-requirements');
  await expect(alert).toContainText('"Send email campaigns" needs "View campaigns"');
  await expect(alert).toContainText('"Send email campaigns" needs the plan feature "Email messaging"');
  await expect(page.getByRole('list', { name: 'What Send email campaigns needs' })).toContainText('Not in the plan');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/plan-maker-missing-desktop.png`, fullPage: true });

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.ant-form-item-explain-error')).toContainText('"Send email campaigns" needs');
  expect((await adminApi.get('/admin/plans')).some((p: { name: string }) => p.name === name)).toBe(false);

  await page.getByRole('button', { name: 'Add required permissions and features' }).click();
  await expect(page.getByTestId('missing-requirements')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Email messaging' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'View campaigns' })).toBeChecked();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/plan-maker-added-desktop.png`, fullPage: true });

  // Unticking View campaigns names the affected permission
  await page.getByRole('checkbox', { name: 'View campaigns' }).uncheck();
  await expect(page.getByTestId('untick-affects')).toContainText('"Send email campaigns" needs "View campaigns"');
  await page.getByTestId('untick-affects').getByRole('button', { name: 'Keep it ticked' }).click();

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved Successfully')).toBeVisible();
  const plan = (await adminApi.get('/admin/plans')).find((p: { name: string }) => p.name === name);
  expect(plan.features.map((f: { feature_key: string }) => f.feature_key).sort()).toEqual(['campaigns', 'messaging.email']);
  await adminApi.delete(`/admin/plans/${plan.id}`);

  // The phone width, a fresh drawer: nothing runs off the screen
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${ADMIN}/plans`);
  await page.getByRole('button', { name: /Add New/ }).click();
  await page.getByRole('switch', { name: 'Campaigns' }).click();
  await page.getByRole('checkbox', { name: 'Send email campaigns' }).check();
  await expect(page.getByTestId('missing-requirements')).toContainText('needs "View campaigns"');
  const drawerOverflow = await page.locator('.ant-drawer-content').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(drawerOverflow).toBeLessThanOrEqual(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/plan-maker-missing-phone.png` });
});
