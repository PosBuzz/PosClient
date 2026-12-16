import { test, expect } from '../support/fixtures';
import { StackApi, login } from '../support/api';
import { CONSUMER } from '../support/env';

// D-133: the default Order Handler role, exactly as the shop gets it, drives the Online Orders screen in a browser. Every call the
// screen makes must succeed for that role (no 401 or 403), the web orders of the earlier journeys are listed, and the figures load.
// Named to sort last, so the orders of J26 and the cancellation journeys exist. Screenshots go to E2E_SHOTS when it is set.
const SHOTS = process.env.E2E_SHOTS;
const STAMP = Date.now();

test('[E2E-J35] the default Order Handler role works the Online Orders screen: list, figures, payment window, no refused call', async ({ consumerPage: page, api, browser }) => {
  test.setTimeout(150_000);
  const roles = await api.get('/consumer/users/roles');
  const handler = roles.find((r: { name: string }) => r.name === 'Order Handler');
  expect(handler, 'the default Order Handler role exists').toBeTruthy();
  const held = handler.permissions.map((p: { permission: { action: string } }) => p.permission.action).sort();
  expect(held).toEqual(['online_store.orders', 'online_store.orders.view', 'online_store.payments.view', 'online_store.view', 'sales']);

  const branches = await api.get('/consumer/branches');
  const email = `e2e-handler-${STAMP}@example.com`;
  const user = await api.post('/consumer/users', { email, name: 'E2E Handler', password: 'PosBuzz!234', role_id: handler.id, branch_ids: [branches[0].id] });

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const handlerPage = await context.newPage();
  const refused: string[] = [];
  handlerPage.on('response', (r) => {
    if (r.url().includes('/api/v1/') && [401, 403].includes(r.status()) && !r.url().includes('/auth/')) refused.push(`${r.status()} ${r.url()}`);
  });
  try {
    await login(handlerPage, false, { email, password: 'PosBuzz!234' });
    const listed = handlerPage.waitForResponse((r) => r.url().includes('/consumer/sales/online-orders/list') && r.status() === 200);
    const stats = handlerPage.waitForResponse((r) => r.url().includes('/consumer/sales/online-orders/stats') && r.status() === 200);
    await handlerPage.goto(`${CONSUMER}/online-orders`);
    await listed;
    await stats;
    await expect(handlerPage.getByRole('heading', { name: /Online Orders/i }).first()).toBeVisible();
    const rows = handlerPage.locator('.ant-table-row');
    expect(await rows.count()).toBeGreaterThan(0);
    if (SHOTS) await handlerPage.screenshot({ path: `${SHOTS}/order-handler-orders-desktop.png`, fullPage: true });

    // the person can open the payment window of an order (payments.view) and change a status (orders)
    await rows.first().getByRole('button', { name: /edit/i }).first().click();
    await expect(handlerPage.getByRole('dialog')).toBeVisible();
    if (SHOTS) await handlerPage.screenshot({ path: `${SHOTS}/order-handler-edit-desktop.png` });
    await handlerPage.keyboard.press('Escape');

    await handlerPage.setViewportSize({ width: 390, height: 844 });
    await expect(rows.first()).toBeVisible();
    const overflow = await handlerPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    if (SHOTS) await handlerPage.screenshot({ path: `${SHOTS}/order-handler-orders-phone.png`, fullPage: true });
    expect(refused).toEqual([]);
  } finally {
    await context.close();
    await new StackApi(page.request).delete(`/consumer/users/${user.id}`);
  }
});
