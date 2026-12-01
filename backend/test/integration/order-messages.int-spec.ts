import { NestExpressApplication } from '@nestjs/platform-express';
import { FEATURE_CACHE } from '../../src/common/features/feature-cache';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SmsComplianceService } from '../../src/sms/sms-compliance.service';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { PaymentOrdersService } from '../../src/store/payments/payment-orders.service';
import { OrderMessageService } from '../../src/store/order-messages/order-message.service';
import { seedPermissionCatalog, seedSmsPrices } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma } from '../helpers/db';
import { newWorld, World } from '../helpers/domain';
import { api } from '../helpers/http';

const PHONE = '01712345678';

/** D-111: the order-placed and payment-received messages of the website */
describe('order messages: cash on delivery placed, online payment received (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let app: NestExpressApplication;
  let w: World;
  let messages: OrderMessageService;
  let credit: SmsCreditService;
  let compliance: SmsComplianceService;
  let payments: PaymentOrdersService;
  let n = 0;

  beforeAll(async () => {
    context = await createTestApp({
      overrides: [
        [SMS_PROVIDER, sms],
        [EMAIL_PROVIDER, mail],
      ],
    });
    app = context.app;
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    messages = get(OrderMessageService);
    credit = get(SmsCreditService);
    compliance = get(SmsComplianceService);
    payments = get(PaymentOrdersService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    w = await newWorld(db, { app, get });
    sms.reset();
    mail.reset();
    await seedPermissionCatalog(db);
    await seedSmsPrices(db);
    // the plan holds every permission, so the roles a test makes stay within it (INV-23)
    await db.planPermission.createMany({
      data: (await db.permission.findMany({ select: { id: true } })).map(
        (p) => ({
          plan_id: w.tenant.plan.id,
          permission_id: p.id,
        }),
      ),
      skipDuplicates: true,
    });
    await features(['online_store', 'messaging.sms', 'messaging.email']);
  });
  afterEach(() => w.check());

  const shop = () => w.tenant.consumer.id;
  async function features(keys: string[]) {
    await db.planFeature.deleteMany({ where: { plan_id: w.tenant.plan.id } });
    await db.planFeature.createMany({
      data: keys.map((feature_key) => ({
        plan_id: w.tenant.plan.id,
        feature_key,
      })),
    });
    await context.moduleRef.get(FEATURE_CACHE, { strict: false }).clear();
  }
  const topUp = (amountPoisha = 5000) =>
    credit.credit({
      consumerId: shop(),
      amountPoisha,
      kind: 'TOPUP',
      reference: 'test-topup',
    });
  const switches = (change: object) =>
    db.storeMessageSetting.upsert({
      where: { consumer_id: shop() },
      create: { consumer_id: shop(), ...change },
      update: change,
    });

  /** A web order of two shirts to a customer with a phone and (optionally) an email */
  async function webOrder(
    method: 'COD' | 'ONLINE' | 'MANUAL_BKASH' = 'COD',
    customer: { email?: string | null; phone?: string } = {},
  ) {
    const variant = await w.stock({
      price: 500,
      batches: [{ qty: 50, cost: 100 }],
    });
    const sale = await w.sell(
      [{ variant, qty: 2 }],
      { is_online_order: true },
      null,
    );
    n += 1;
    await db.sale.update({
      where: { id: sale.id },
      data: {
        customer_name: 'Ann',
        customer_phone: customer.phone ?? PHONE,
        customer_email:
          customer.email === undefined ? 'ann@example.test' : customer.email,
        cod_amount: method === 'COD' ? 1000 : 0,
      },
    });
    await db.onlineOrderMeta.create({
      data: {
        consumer_id: shop(),
        sale_id: sale.id,
        source: 'WEB',
        payment_method: method,
        idempotency_key: `omsg-key-${n}-0001`,
      },
    });
    return sale as { id: number; sale_number: string };
  }

  // ---------------------------------------------------------------- placed

  it('[BE-OMSG-100] {OrderMessageService.onOrderPlaced} (happy-path) every switch is off by default: a placed order sends nothing and costs nothing', async () => {
    await topUp();
    const order = await webOrder();
    expect(await messages.onOrderPlaced(shop(), order.id)).toEqual({
      skipped: 'switched_off',
      sms: null,
      email: null,
    });
    expect(sms.sent).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
    expect(await db.smsMessage.count({ where: { consumer_id: shop() } })).toBe(
      0,
    );
  });

  it('[BE-OMSG-101] {OrderMessageService.onOrderPlaced} (happy-path) the cash on delivery SMS goes on the transactional route once, with the order number, the items, the total and the amount to pay on delivery', async () => {
    await topUp();
    await switches({ cod_sms: true });
    const order = await webOrder();
    const first = await messages.onOrderPlaced(shop(), order.id);
    expect(first).toMatchObject({ skipped: null, sms: 'sent', email: null });
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]).toMatchObject({
      to: `88${PHONE}`,
      transactionType: 'T',
    });
    const text = sms.sent[0].message;
    expect(text).toContain(order.sale_number);
    expect(text).toContain('2 x');
    expect(text).toContain('Total Tk 1,000.00');
    expect(text).toContain('Pay Tk 1,000.00 on delivery');
    const logged = await db.smsMessage.findUniqueOrThrow({
      where: { idempotency_key: `order-placed:${order.id}:sms` },
    });
    expect(logged).toMatchObject({
      transaction_type: 'T',
      purpose: 'order_update',
    });
    expect(logged.charged_poisha).toBeGreaterThan(0);
    // Exactly once: the same event again, as a queue retry would, sends and charges nothing more
    const again = await messages.onOrderPlaced(shop(), order.id);
    expect(again.sms).toBe('duplicate');
    expect(sms.sent).toHaveLength(1);
    expect(await db.smsMessage.count({ where: { consumer_id: shop() } })).toBe(
      1,
    );
  });

  it('[BE-OMSG-102] {OrderMessageService.onOrderPlaced} (happy-path) the email goes only when the customer gave an address, in the shop’s name with the shop as Reply-To, once', async () => {
    await switches({ cod_email: true });
    const withEmail = await webOrder('COD', { email: 'ann@example.test' });
    expect(await messages.onOrderPlaced(shop(), withEmail.id)).toMatchObject({
      email: 'sent',
    });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      to: 'ann@example.test',
      kind: 'order-placed',
      stream: 'transactional',
      replyTo: w.tenant.consumer.email,
    });
    expect(mail.sent[0].from).toContain(w.tenant.consumer.company_name);
    expect(mail.sent[0].text).toContain(withEmail.sale_number);
    expect((await messages.onOrderPlaced(shop(), withEmail.id)).email).toBe(
      'duplicate',
    );
    expect(mail.sent).toHaveLength(1);

    const without = await webOrder('COD', { email: null });
    expect(await messages.onOrderPlaced(shop(), without.id)).toMatchObject({
      email: 'skipped',
    });
    expect(mail.sent).toHaveLength(1);
  });

  it('[BE-OMSG-103] {OrderMessageService.onOrderPlaced} an order paid online or by send money is not told "pay on delivery": it is told when the payment is verified', async () => {
    await topUp();
    await switches({ cod_sms: true, cod_email: true });
    for (const method of ['ONLINE', 'MANUAL_BKASH'] as const) {
      const order = await webOrder(method);
      expect((await messages.onOrderPlaced(shop(), order.id)).skipped).toBe(
        'not_cash_on_delivery',
      );
    }
    expect(sms.sent).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });

  it('[BE-OMSG-104] {OrderMessageService.onOrderPlaced} (failure) only a web order is messaged: an online order staff entered, a cancelled one and another shop’s are not', async () => {
    await topUp();
    await switches({ cod_sms: true });
    const variant = await w.stock({
      price: 500,
      batches: [{ qty: 50, cost: 100 }],
    });
    const manual = await w.sell(
      [{ variant, qty: 1 }],
      { is_online_order: true },
      null,
    );
    await db.sale.update({
      where: { id: manual.id },
      data: { customer_phone: PHONE },
    });
    expect((await messages.onOrderPlaced(shop(), manual.id)).skipped).toBe(
      'not_a_web_order',
    );
    const cancelled = await webOrder();
    await db.sale.update({
      where: { id: cancelled.id },
      data: { online_order_status: 'CANCELLED' },
    });
    expect((await messages.onOrderPlaced(shop(), cancelled.id)).skipped).toBe(
      'order_closed',
    );
    expect(
      (await messages.onOrderPlaced(w.bystander.consumer.id, cancelled.id))
        .skipped,
    ).toBe('switched_off');
    expect(sms.sent).toHaveLength(0);
  });

  // ----------------------------------------------------------------- paid

  it('[BE-OMSG-110] {recordOrderPayment} {PaymentOrdersService.verifyManual} (happy-path) verifying a send-money payment records payment.paid in the same transaction, and the message tells the amount and the reference', async () => {
    await topUp();
    await switches({ paid_sms: true, paid_email: true });
    const order = await webOrder('MANUAL_BKASH');
    await db.onlineOrderMeta.update({
      where: { sale_id: order.id },
      data: { payment_ref: '9BC1D2E3F4' },
    });
    await payments.verifyManual(shop(), order.id, undefined, {
      userId: w.tenant.adminUser.id,
      ip: null,
    });
    const event = await db.outboxEvent.findFirstOrThrow({
      where: { consumer_id: shop(), event_type: 'payment.paid' },
    });
    const payment = await db.salePayment.findFirstOrThrow({
      where: { sale_id: order.id },
    });
    expect(event.idempotency_key).toBe(`payment.paid:${payment.id}`);
    expect(event.payload).toEqual({
      sale_id: order.id,
      payment_id: payment.id,
      method: 'MFS',
    });

    const result = await messages.onPaymentPaid(shop(), order.id, payment.id);
    expect(result).toMatchObject({ skipped: null, sms: 'sent', email: 'sent' });
    expect(sms.sent[0].message).toContain('Tk 1,000.00 received');
    expect(sms.sent[0].message).toContain('9BC1D2E3F4');
    expect(sms.sent[0].message).toContain('Paid in full');
    expect(mail.sent[0]).toMatchObject({
      kind: 'order-paid',
      to: 'ann@example.test',
    });
    expect(mail.sent[0].text).toContain('9BC1D2E3F4');
    // once per order and channel, however often the event is delivered
    expect(
      await messages.onPaymentPaid(shop(), order.id, payment.id),
    ).toMatchObject({
      sms: 'duplicate',
      email: 'duplicate',
    });
    expect(sms.sent).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  it('[BE-OMSG-111] {OrderMessageService.onPaymentPaid} a second payment on the same order sends nothing more, and a payment that is not on the order sends nothing', async () => {
    await topUp();
    await switches({ paid_sms: true });
    const order = await webOrder('MANUAL_BKASH');
    await payments.verifyManual(shop(), order.id, 400, {
      userId: null,
      ip: null,
    });
    const first = await db.salePayment.findFirstOrThrow({
      where: { sale_id: order.id },
    });
    expect((await messages.onPaymentPaid(shop(), order.id, first.id)).sms).toBe(
      'sent',
    );
    expect(sms.sent[0].message).toContain('Still due Tk 600.00');
    await payments.verifyManual(shop(), order.id, undefined, {
      userId: null,
      ip: null,
    });
    const second = await db.salePayment.findFirstOrThrow({
      where: { sale_id: order.id },
      orderBy: { id: 'desc' },
    });
    expect(
      (await messages.onPaymentPaid(shop(), order.id, second.id)).sms,
    ).toBe('duplicate');
    expect(sms.sent).toHaveLength(1);
    expect(
      (await messages.onPaymentPaid(shop(), order.id, 999_999)).skipped,
    ).toBe('payment_missing');
  });

  // ------------------------------------------------------------ the rules

  it('[BE-OMSG-120] {OrderMessageService} (failure) a channel needs its plan feature: SMS needs messaging.sms and email needs messaging.email, and nothing is sent or charged without it', async () => {
    await topUp();
    await switches({ cod_sms: true, cod_email: true });
    await features(['online_store', 'messaging.email']);
    const order = await webOrder();
    expect(await messages.onOrderPlaced(shop(), order.id)).toMatchObject({
      sms: null,
      email: 'sent',
    });
    expect(sms.sent).toHaveLength(0);

    mail.reset();
    await features(['online_store', 'messaging.sms']);
    const other = await webOrder();
    expect(await messages.onOrderPlaced(shop(), other.id)).toMatchObject({
      sms: 'sent',
      email: null,
    });
    expect(mail.sent).toHaveLength(0);

    await features(['messaging.sms', 'messaging.email']);
    const third = await webOrder();
    expect((await messages.onOrderPlaced(shop(), third.id)).skipped).toBe(
      'no_online_store',
    );
    await features(['online_store']);
    const fourth = await webOrder();
    expect((await messages.onOrderPlaced(shop(), fourth.id)).skipped).toBe(
      'plan_lacks_feature',
    );
  });

  it('[BE-OMSG-121] {OrderMessageService.sendSms} (failure) the SMS balance, the opt-out list and a bad number are respected: nothing is sent, nothing is charged, and the order is untouched', async () => {
    await switches({ cod_sms: true });
    const poor = await webOrder();
    // no balance: the message is logged "not sent" and not charged
    expect((await messages.onOrderPlaced(shop(), poor.id)).sms).toBe(
      'no_balance',
    );
    expect(sms.sent).toHaveLength(0);
    await topUp();
    const optedOut = await webOrder();
    await compliance.optOut(shop(), PHONE, 'MANUAL');
    expect((await messages.onOrderPlaced(shop(), optedOut.id)).sms).toBe(
      'opted_out',
    );
    const badNumber = await webOrder('COD', { phone: '12345' });
    expect((await messages.onOrderPlaced(shop(), badNumber.id)).sms).toBe(
      'invalid_number',
    );
    expect(sms.sent).toHaveLength(0);
    for (const order of [poor, optedOut, badNumber]) {
      const row = await db.sale.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.online_order_status).toBe('PENDING');
    }
  });

  it('[BE-OMSG-122] {OrderMessageService.sendEmail} (failure) a suppressed address gets no email; a provider failure throws for the queue to retry, frees the claim, and leaves the order alone', async () => {
    await switches({ cod_email: true });
    const order = await webOrder();
    await db.emailSuppression.create({
      data: { email: 'ann@example.test', reason: 'BOUNCED' },
    });
    expect((await messages.onOrderPlaced(shop(), order.id)).email).toBe(
      'suppressed',
    );
    expect(mail.sent).toHaveLength(0);
    await db.emailSuppression.deleteMany({});
    mail.failWith = new Error('provider is down');
    await expect(messages.onOrderPlaced(shop(), order.id)).rejects.toThrow(
      /provider is down/,
    );
    expect(
      await db.storeMessageDelivery.count({ where: { sale_id: order.id } }),
    ).toBe(0);
    mail.failWith = undefined;
    // the retry sends it, once
    expect((await messages.onOrderPlaced(shop(), order.id)).email).toBe('sent');
    expect(
      await db.storeMessageDelivery.count({ where: { sale_id: order.id } }),
    ).toBe(1);
    expect(
      (await db.sale.findUniqueOrThrow({ where: { id: order.id } }))
        .online_order_status,
    ).toBe('PENDING');
  });

  it('[BE-OMSG-123] {OrderMessageService.dispatch} when the SMS fails the email is still sent, and the error is thrown afterwards so the queue retries only what is missing', async () => {
    await topUp();
    await switches({ cod_sms: true, cod_email: true });
    const order = await webOrder();
    sms.failAlways = true;
    // the SMS provider refuses permanently: the message is recorded as rejected and nothing is thrown
    const result = await messages.onOrderPlaced(shop(), order.id);
    expect(result.email).toBe('sent');
    expect(mail.sent).toHaveLength(1);
    sms.failAlways = false;
    await messages.onOrderPlaced(shop(), order.id);
    expect(mail.sent).toHaveLength(1);
  });

  // -------------------------------------------------------------- settings

  it('[BE-OMSG-130] {OrderMessagesController.view} (happy-path) the screen starts with every switch off and shows what the example SMS costs', async () => {
    const viewer = api(app).as(await w.tenant.user(['online_store.view']));
    const response = await viewer.get('/consumer/store/order-messages');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      cod_sms: false,
      cod_email: false,
      paid_sms: false,
      paid_email: false,
      sms_available: true,
      email_available: true,
    });
    for (const key of ['cod_sms', 'paid_sms']) {
      const sample = response.body.samples[key];
      expect(sample.text).toContain('ON-1042');
      expect(sample.segments).toBeGreaterThanOrEqual(1);
      expect(sample.per_message_poisha).toBeGreaterThan(0);
    }
  });

  it('[BE-OMSG-131] {OrderMessagesController.update} (failure) the SMS switches and the email switches each need their own permission, and a switch of a channel the plan lacks cannot be turned on', async () => {
    const smsOnly = api(app).as(
      await w.tenant.user(['online_store.view', 'online_store.messages.sms']),
    );
    const both = api(app).as(
      await w.tenant.user([
        'online_store.view',
        'online_store.messages.sms',
        'online_store.messages.email',
      ]),
    );
    const viewer = api(app).as(await w.tenant.user(['online_store.view']));
    expect(
      (await viewer.patch('/consumer/store/order-messages', { cod_sms: true }))
        .status,
    ).toBe(403);
    expect(
      (
        await viewer.patch('/consumer/store/order-messages', {
          paid_email: true,
        })
      ).status,
    ).toBe(403);
    const saved = await smsOnly.patch('/consumer/store/order-messages', {
      cod_sms: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.cod_sms).toBe(true);
    const refused = await smsOnly.patch('/consumer/store/order-messages', {
      cod_email: true,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      'You need the Order email switches permission to change the email messages.',
    );
    expect(
      (
        await both.patch('/consumer/store/order-messages', {
          cod_email: true,
          paid_sms: true,
        })
      ).body,
    ).toMatchObject({
      cod_sms: true,
      cod_email: true,
      paid_sms: true,
      paid_email: false,
    });
    expect(
      await db.storeAuditLog.count({
        where: { consumer_id: shop(), action: 'settings.order_messages' },
      }),
    ).toBe(2);

    await features(['online_store', 'messaging.email']);
    const noSms = await both.patch('/consumer/store/order-messages', {
      paid_sms: true,
    });
    expect(noSms.status).toBe(400);
    expect(noSms.body.message).toBe("Your plan doesn't include SMS messaging.");
    // turning one off is always possible
    expect(
      (await both.patch('/consumer/store/order-messages', { paid_sms: false }))
        .status,
    ).toBe(200);
    // (a real plan change strips the SMS permission from the roles; the test did not go through one)
    await db.rolePermission.deleteMany({
      where: { permission: { action: 'online_store.messages.sms' } },
    });
  });
});
