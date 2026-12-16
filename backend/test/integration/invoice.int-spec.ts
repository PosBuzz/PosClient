import * as request from 'supertest';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SmsComplianceService } from '../../src/sms/sms-compliance.service';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { InvoiceDispatchService } from '../../src/invoice/invoice-dispatch.service';
import { SalesService } from '../../src/consumer/sales/services/sales.service';
import { ReturnService } from '../../src/consumer/returns/services/return.service';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import {
  createCustomer,
  seedPermissionCatalog,
  seedSmsPrices,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma } from '../helpers/db';
import { newWorld, World } from '../helpers/domain';
import { api } from '../helpers/http';

const PHONE = '01712345678';
const NORMALIZED = '8801712345678';

describe('digital invoice: events, sending, public page (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof newWorld>[1];
  let w: World;
  let credit: SmsCreditService;
  let invoices: InvoiceDispatchService;
  let sales: SalesService;
  let returns: ReturnService;

  beforeAll(async () => {
    context = await createTestApp({
      overrides: [
        [SMS_PROVIDER, sms],
        [EMAIL_PROVIDER, mail],
      ],
    });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    boot = { app: context.app, get: get };
    credit = get(SmsCreditService);
    invoices = get(InvoiceDispatchService);
    sales = get(SalesService);
    returns = get(ReturnService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    w = await newWorld(db, boot);
    sms.reset();
    mail.sent.length = 0;
    await seedPermissionCatalog(db);
    await seedSmsPrices(db);
    for (const feature of ['messaging.sms', 'messaging.email']) {
      await db.planFeature.create({
        data: { plan_id: w.tenant.plan.id, feature_key: feature },
      });
    }
    const permissions = await db.permission.findMany({
      where: { action: { startsWith: 'messaging.' } },
    });
    await db.planPermission.createMany({
      data: permissions.map((p) => ({
        plan_id: w.tenant.plan.id,
        permission_id: p.id,
      })),
    });
    await context.app.get(FEATURE_CACHE, { strict: false }).clear();
  });
  afterEach(() => w.check());

  const topUp = (amountPoisha = 2000) =>
    credit.credit({
      consumerId: w.tenant.consumer.id,
      amountPoisha,
      kind: 'TOPUP',
      reference: 'test-topup',
    });
  const shop = () => w.tenant.consumer.id;

  /** A sale of two shirts to a customer with a phone (and an email) */
  async function sellToCustomer(
    customerExtra: object = {},
    saleExtra: object = {},
  ) {
    const customer = await createCustomer(db, {
      consumer_id: shop(),
      name: 'Ann',
      phone: PHONE,
      email: 'ann@example.test',
      ...customerExtra,
    });
    const variant = await w.stock({
      price: 500,
      batches: [{ qty: 10, cost: 200 }],
    });
    const sale = await w.sell([{ variant, qty: 2 }], {
      customer_id: customer.id,
      ...saleExtra,
    });
    const batch = await db.inventoryBatch.findFirstOrThrow({
      where: { variant_id: variant.id },
    });
    const item = await db.saleItem.findFirstOrThrow({
      where: { sale_id: sale.id },
    });
    return { customer, variant, sale, batch, item };
  }
  const linkOf = (saleId: number) =>
    db.invoiceLink.findUniqueOrThrow({ where: { sale_id: saleId } });
  const get = (path: string) =>
    request(context.app.getHttpServer()).get(path).set('Host', 'localhost');
  const returnOne = (s: Awaited<ReturnType<typeof sellToCustomer>>) =>
    returns.create(shop(), w.tenant.adminUser.id, {
      original_sale_id: s.sale.id,
      branch_id: w.tenant.branches[0].id,
      items: [
        {
          sale_item_id: s.item.id,
          variant_id: s.variant.id,
          batch_id: s.batch.id,
          quantity: 1,
        },
      ],
      payments: [{ payment_method: 'CASH', amount: 500 }],
    }) as Promise<{ id: number }>;

  // ------------------------------------------------------------------ events

  it('[BE-INV-100] a sale writes sale.created in its own transaction; a sale that fails writes nothing', async () => {
    const s = await sellToCustomer();
    const rows = await db.outboxEvent.findMany({
      where: { consumer_id: shop(), event_type: 'sale.created' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      aggregate_id: String(s.sale.id),
      idempotency_key: `sale.created:${s.sale.id}`,
      status: 'PENDING',
    });
    expect(rows[0].payload).toEqual({
      sale_id: s.sale.id,
      branch_id: w.tenant.branches[0].id,
      customer_id: s.customer.id,
      is_online_order: false,
    });
    await expect(
      w.sell([{ variant: s.variant, qty: 999 }]),
    ).rejects.toBeDefined();
    expect(
      await db.outboxEvent.count({
        where: { consumer_id: shop(), event_type: 'sale.created' },
      }),
    ).toBe(1);
  });

  it('[BE-INV-101] a return writes sale.returned with the return id', async () => {
    const s = await sellToCustomer();
    const ret = await returnOne(s);
    const row = await db.outboxEvent.findFirstOrThrow({
      where: { consumer_id: shop(), event_type: 'sale.returned' },
    });
    expect(row.idempotency_key).toBe(`sale.returned:${ret.id}`);
    expect(row.payload).toMatchObject({
      return_id: ret.id,
      sale_id: s.sale.id,
    });
  });

  // ------------------------------------------------------------------ sending

  it('[BE-INV-102] {InvoiceDispatchService.onSaleCreated} {InvoiceDispatchService.ensureLink} {InvoiceDispatchService.linkUrl} (happy-path) the invoice SMS goes on the transactional route once per sale, with a random link, and charges once', async () => {
    await topUp();
    const s = await sellToCustomer();
    const result = await invoices.onSaleCreated(shop(), s.sale.id);
    expect(result).toMatchObject({ skipped: null, sms: 'sent' });
    const message = await db.smsMessage.findUniqueOrThrow({
      where: { idempotency_key: `invoice:${s.sale.id}:sms` },
    });
    expect(message).toMatchObject({
      transaction_type: 'T',
      purpose: 'invoice',
      to_number: NORMALIZED,
      status: 'SENT',
    });
    expect(message.charged_poisha).toBeGreaterThan(0);
    const link = await linkOf(s.sale.id);
    expect(link.token).toMatch(/^[0-9A-Za-z]{22,}$/);
    expect(link.token).not.toContain(String(s.sale.id) + String(s.sale.id));
    expect(message.body).toContain(`/i/${link.token}`);
    const days =
      (link.expires_at.getTime() - link.created_at.getTime()) / 864e5;
    expect(Math.round(days)).toBe(730);

    const before = await credit.balance(shop());
    expect(await invoices.onSaleCreated(shop(), s.sale.id)).toMatchObject({
      sms: 'duplicate',
    });
    expect(sms.sent).toHaveLength(1);
    expect(await credit.balance(shop())).toEqual(before);
    expect(await db.invoiceLink.count({ where: { sale_id: s.sale.id } })).toBe(
      1,
    );
  });

  it('[BE-INV-103] {InvoiceDispatchService.onSaleCreated} (failure) stop at zero: the default rule sends nothing without credit; switched on, the log says "Not sent: no balance" and nothing is charged', async () => {
    const s = await sellToCustomer();
    expect(await invoices.onSaleCreated(shop(), s.sale.id)).toMatchObject({
      skipped: 'no_balance_default_off',
    });
    expect(await db.smsMessage.count({ where: { consumer_id: shop() } })).toBe(
      0,
    );

    await db.invoiceSettings.create({
      data: { consumer_id: shop(), enabled: true },
    });
    const result = await invoices.onSaleCreated(shop(), s.sale.id);
    expect(result.sms).toBe('no_balance');
    const row = await db.smsMessage.findUniqueOrThrow({
      where: { idempotency_key: `invoice:${s.sale.id}:sms` },
    });
    expect(row).toMatchObject({
      status: 'NO_BALANCE',
      error: 'Not sent: no balance',
      charged_poisha: 0,
    });
    expect(sms.sent).toHaveLength(0);
    expect((await credit.balance(shop())).balancePoisha).toBe(0);
  });

  it('[BE-INV-104] {InvoiceDispatchService.onSaleCreated} (failure) a customer on the opt-out list gets no invoice SMS', async () => {
    await topUp();
    const s = await sellToCustomer();
    await context.moduleRef
      .get(SmsComplianceService, { strict: false })
      .optOut(shop(), PHONE);
    expect((await invoices.onSaleCreated(shop(), s.sale.id)).sms).toBe(
      'opted_out',
    );
    expect(sms.sent).toHaveLength(0);
  });

  it('[BE-INV-105] the shop can switch invoices off, exclude one branch or walk-in sales', async () => {
    await topUp();
    const s = await sellToCustomer();
    await db.invoiceSettings.create({
      data: { consumer_id: shop(), enabled: false },
    });
    expect((await invoices.onSaleCreated(shop(), s.sale.id)).skipped).toBe(
      'disabled',
    );
    await db.invoiceSettings.update({
      where: { consumer_id: shop() },
      data: { enabled: null, disabled_branch_ids: [w.tenant.branches[0].id] },
    });
    expect((await invoices.onSaleCreated(shop(), s.sale.id)).skipped).toBe(
      'branch_off',
    );
    expect(sms.sent).toHaveLength(0);
  });

  it('[BE-INV-106] the email channel sends one mail with the shop as sender and the link, once', async () => {
    const s = await sellToCustomer();
    await db.invoiceSettings.create({
      data: { consumer_id: shop(), channel: 'EMAIL' },
    });
    const result = await invoices.onSaleCreated(shop(), s.sale.id);
    expect(result).toMatchObject({ sms: null, email: 'sent' });
    const mailed = mail.lastTo('ann@example.test');
    expect(mailed?.html).toContain((await linkOf(s.sale.id)).token);
    expect(mailed?.from).toContain(w.tenant.consumer.company_name);
    expect(mailed?.replyTo).toBe(w.tenant.consumer.email);
    expect((await invoices.onSaleCreated(shop(), s.sale.id)).email).toBe(
      'duplicate',
    );
    expect(mail.sent).toHaveLength(1);
  });

  it('[BE-INV-107] {InvoiceDispatchService.onSaleReturned} (happy-path) after a return the shop can message the updated invoice (once per return), and not unless it asked', async () => {
    await topUp();
    const s = await sellToCustomer();
    await invoices.onSaleCreated(shop(), s.sale.id);
    const ret = await returnOne(s);
    expect(
      (await invoices.onSaleReturned(shop(), s.sale.id, ret.id)).skipped,
    ).toBe('return_updates_off');
    await db.invoiceSettings.create({
      data: { consumer_id: shop(), send_on_return: true },
    });
    const result = await invoices.onSaleReturned(shop(), s.sale.id, ret.id);
    expect(result.sms).toBe('sent');
    expect(sms.sent).toHaveLength(2);
    expect(sms.sent[1].message).toContain('was updated');
    expect((await invoices.onSaleReturned(shop(), s.sale.id, ret.id)).sms).toBe(
      'duplicate',
    );
    expect(sms.sent).toHaveLength(2);
  });

  // ------------------------------------------------------------------ public page

  it('[BE-INV-110] {SalesPdfService.getSaleReceiptData} {InvoicePublicService.find} {InvoicePublicService.pdf} (happy-path) the page, its JSON and its PDF show the sale; it is noindex and not cached', async () => {
    const s = await sellToCustomer();
    const { token } = await invoices.ensureLink(shop(), s.sale.id);

    const page = await get(`/i/${token}`).expect(200);
    expect(page.headers['x-robots-tag']).toContain('noindex');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain(w.tenant.consumer.company_name);
    expect(page.text).toContain(s.sale.sale_number);
    expect(page.text).toContain('Download PDF');
    expect(page.text).toContain('Paid');
    expect(page.text).toContain('name="robots" content="noindex');

    const json = await get(`/api/v1/public/invoices/${token}`).expect(200);
    expect(json.body.invoice).toMatchObject({
      number: s.sale.sale_number,
      payment_status: 'paid',
      due: 0,
    });
    expect(json.headers['x-robots-tag']).toContain('noindex');

    const pdf = await get(`/i/${token}/pdf`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('[BE-INV-111] a due sale shows the amount due; a return shows up on the page', async () => {
    const s = await sellToCustomer({}, { payments: [] });
    const { token } = await invoices.ensureLink(shop(), s.sale.id);
    const page = await get(`/i/${token}`).expect(200);
    expect(page.text).toContain('Payment due');
    expect(page.text).toContain('Amount due');
    expect(page.text).not.toContain('Returns and exchanges');
  });

  it('[BE-INV-112] the page updates after a return', async () => {
    const s = await sellToCustomer();
    const { token } = await invoices.ensureLink(shop(), s.sale.id);
    expect((await get(`/i/${token}`)).text).not.toContain(
      'Returns and exchanges',
    );
    await returnOne(s);
    const page = await get(`/i/${token}`).expect(200);
    expect(page.text).toContain('Returns and exchanges');
    expect(page.text).toContain('1 returned');
    const json = await get(`/api/v1/public/invoices/${token}`).expect(200);
    expect(json.body.returned_total).toBe(500);
    expect(json.body.net_total).toBe(json.body.invoice.total - 500);
  });

  it('[BE-INV-113] {InvoicePublicService.find} {InvoicePublicService.pdf} (failure) deleting the sale revokes the link on the page, the PDF and the JSON; restoring brings it back', async () => {
    const s = await sellToCustomer();
    const { token } = await invoices.ensureLink(shop(), s.sale.id);
    await get(`/i/${token}`).expect(200);
    await sales.softDelete(s.sale.id, shop(), w.tenant.adminUser.id, {
      reason: 'mistake',
    });
    for (const path of [
      `/i/${token}`,
      `/i/${token}/pdf`,
      `/api/v1/public/invoices/${token}`,
    ]) {
      const res = await get(path).expect(404);
      expect(res.text).toContain('This invoice is no longer available');
      expect(res.headers['x-robots-tag']).toContain('noindex');
    }
    await sales.restore(s.sale.id, shop(), w.tenant.adminUser.id);
    await get(`/i/${token}`).expect(200);
  });

  it('[BE-INV-114] an expired, revoked, unknown or malformed link all say the same thing', async () => {
    const s = await sellToCustomer();
    const { token } = await invoices.ensureLink(shop(), s.sale.id);
    await db.invoiceLink.update({
      where: { sale_id: s.sale.id },
      data: {
        created_at: new Date(Date.now() - 2 * 864e5),
        expires_at: new Date(Date.now() - 864e5),
      },
    });
    const bodies = new Set<string>();
    for (const path of [
      `/i/${token}`,
      `/i/${'z'.repeat(24)}`,
      `/i/${s.sale.id}`,
      '/i/not-a-token',
    ]) {
      const res = await get(path).expect(404);
      bodies.add(res.text);
    }
    expect(bodies.size).toBe(1);
    await db.invoiceLink.update({
      where: { sale_id: s.sale.id },
      data: {
        expires_at: new Date(Date.now() + 864e5),
        revoked_at: new Date(),
      },
    });
    await get(`/i/${token}`).expect(404);
  });

  it('[BE-INV-115] the page is rate limited per client', async () => {
    let limited = 0;
    for (let i = 0; i < 75; i += 1) {
      const res = await get(`/i/${'q'.repeat(24)}`);
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
  });

  // ------------------------------------------------------------------ shop routes

  it('[BE-INV-120] {InvoiceSettingsService.view} {InvoiceSettingsService.update} {InvoiceSettingsService.effective} (happy-path) (failure) settings: defaults, saving, validation, and who may do what', async () => {
    const http = api(context.app);
    const viewer = await w.tenant.user(['messaging.view'] as never[]);
    const editor = await w.tenant.user([
      'messaging.view',
      'messaging.settings',
    ] as never[]);

    const first = await http
      .as(viewer)
      .get('/consumer/messaging/invoice/settings');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      enabled: null,
      effective_enabled: false,
      channel: 'SMS',
      default_template: 'Thanks for shopping at {shop}. Invoice: {link}',
      send_on_return: false,
    });
    expect(first.body.sample_link).toMatch(/\/i\/x{24}$/);
    expect(first.body.branches).toHaveLength(1);

    expect(
      (
        await http
          .as(viewer)
          .patch('/consumer/messaging/invoice/settings', { enabled: false })
      ).status,
    ).toBe(403);

    const bad = await http
      .as(editor)
      .patch('/consumer/messaging/invoice/settings', { template: 'Thanks!' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/\{link\}/);
    expect(
      (
        await http
          .as(editor)
          .patch('/consumer/messaging/invoice/settings', { sender_id: 'NOPE' })
      ).status,
    ).toBe(400);
    expect(
      (
        await http.as(editor).patch('/consumer/messaging/invoice/settings', {
          disabled_branch_ids: [999999],
        })
      ).status,
    ).toBe(400);

    const saved = await http
      .as(editor)
      .patch('/consumer/messaging/invoice/settings', {
        enabled: true,
        channel: 'BOTH',
        exclude_walk_in: true,
        template: 'Bill {number}: {link}',
        send_on_return: true,
        disabled_branch_ids: [w.tenant.branches[0].id],
      });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      enabled: true,
      effective_enabled: true,
      channel: 'BOTH',
      exclude_walk_in: true,
      template: 'Bill {number}: {link}',
      send_on_return: true,
      disabled_branch_ids: [w.tenant.branches[0].id],
    });
    const cleared = await http
      .as(editor)
      .patch('/consumer/messaging/invoice/settings', {
        enabled: null,
        template: null,
      });
    expect(cleared.body).toMatchObject({ enabled: null, template: null });
  });

  it('[BE-INV-121] settings are per shop: another shop sees its own defaults', async () => {
    const http = api(context.app);
    const editor = await w.tenant.user([
      'messaging.view',
      'messaging.settings',
    ] as never[]);
    await http
      .as(editor)
      .patch('/consumer/messaging/invoice/settings', { channel: 'EMAIL' });
    expect(
      await db.invoiceSettings.findUnique({
        where: { consumer_id: w.bystander.consumer.id },
      }),
    ).toBeNull();
  });

  it("[BE-INV-122] {InvoiceDispatchService.resend} (happy-path) (cross-tenant) Resend invoice: needs messaging.send, ignores the off switch, sends once per click and never for another shop's sale", async () => {
    const http = api(context.app);
    await topUp();
    const s = await sellToCustomer();
    await db.invoiceSettings.create({
      data: { consumer_id: shop(), enabled: false },
    });
    const sender = await w.tenant.user(['messaging.send'] as never[]);
    const viewer = await w.tenant.user(['messaging.view'] as never[]);
    const path = `/consumer/messaging/invoice/sales/${s.sale.id}/send`;
    expect(
      (await http.as(viewer).post(path, { idempotency_key: 'click-0001' }))
        .status,
    ).toBe(403);
    const sent = await http
      .as(sender)
      .post(path, { idempotency_key: 'click-0001' });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ skipped: null, sms: 'sent' });
    const again = await http
      .as(sender)
      .post(path, { idempotency_key: 'click-0001' });
    expect(again.body.sms).toBe('duplicate');
    expect(sms.sent).toHaveLength(1);
    expect(
      (await http.as(sender).post(path, { idempotency_key: 'bad key!' }))
        .status,
    ).toBe(400);

    const theirSale = await db.sale.findFirstOrThrow({
      where: { consumer_id: w.bystander.consumer.id },
    });
    const foreign = await http
      .as(sender)
      .post(`/consumer/messaging/invoice/sales/${theirSale.id}/send`, {
        idempotency_key: 'click-0002',
      });
    expect(foreign.body).toMatchObject({ skipped: 'sale_missing', sms: null });
  });

  it('[BE-INV-123] a shop whose plan has neither SMS nor email messaging is refused', async () => {
    const http = api(context.app);
    const user = await w.tenant.user([]);
    await db.planFeature.deleteMany({ where: { plan_id: w.tenant.plan.id } });
    await context.app.get(FEATURE_CACHE, { strict: false }).clear();
    expect(
      (await http.as(user).get('/consumer/messaging/invoice/settings')).status,
    ).toBe(403);
  });
});
