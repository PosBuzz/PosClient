import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '../../src/config/config.service';
import { QueueService } from '../../src/queue/queue.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ConsumerPurgeService } from '../../src/admin/consumer/services/consumer-purge.service';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SmsComplianceService } from '../../src/sms/sms-compliance.service';
import { SmsControlsService } from '../../src/sms/sms-controls.service';
import { SmsRateLimiter } from '../../src/sms/sms-rate-limiter';
import { SmsSenderService } from '../../src/sms/sms-sender.service';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import {
  SmsFreeCreditService,
  dhakaMonth,
} from '../../src/sms/sms-free-credit.service';
import { SmsPricingService } from '../../src/sms/sms-pricing.service';
import { SmsService } from '../../src/sms/sms.service';
import { SMS_PROVIDER, SmsSendError } from '../../src/sms/sms.types';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import {
  createAdmin,
  createTenant,
  seedPermissionCatalog,
  seedSmsPrices,
} from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';

const NUMBER = '01712345678';
const NORMALIZED = '8801712345678';
const idOf = (outcome: unknown) => (outcome as { messageId: string }).messageId;

describe('SMS: credit ledger and send pipeline (real Postgres)', () => {
  const db = getPrisma();
  const provider = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let sms: SmsService;
  let credit: SmsCreditService;
  let pricing: SmsPricingService;
  let controls: SmsControlsService;
  let freeCredit: SmsFreeCreditService;
  let senders: SmsSenderService;
  let compliance: SmsComplianceService;
  let limiter: SmsRateLimiter;
  let queue: QueueService;
  let tenant: Awaited<ReturnType<typeof createTenant>>;
  let counter = 0;
  const key = () => `test:${++counter}`;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, provider]] });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    sms = get(SmsService);
    credit = get(SmsCreditService);
    pricing = get(SmsPricingService);
    controls = get(SmsControlsService);
    freeCredit = get(SmsFreeCreditService);
    senders = get(SmsSenderService);
    compliance = get(SmsComplianceService);
    limiter = get(SmsRateLimiter);
    queue = get(QueueService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    provider.reset();
    await seedSmsPrices(db);
    tenant = await createTenant(db);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
    expect(await credit.verifyLedger()).toEqual([]);
  });

  const topUp = (amountPoisha: number, consumerId = tenant.consumer.id) =>
    credit.credit({
      consumerId,
      amountPoisha,
      kind: 'TOPUP',
      reference: 'bKash TX123',
      actorAdminId: null,
    });
  const send = (over: Partial<Parameters<SmsService['send']>[0]> = {}) =>
    sms.send({
      consumerId: tenant.consumer.id,
      to: NUMBER,
      body: 'Your invoice is ready',
      type: 'T',
      idempotencyKey: key(),
      ...over,
    });
  const balance = async (consumerId = tenant.consumer.id) =>
    (await credit.balance(consumerId)).balancePoisha;
  const message = (id: string) =>
    db.smsMessage.findUniqueOrThrow({ where: { id: BigInt(id) } });
  const ledgerKinds = async () =>
    (
      await db.creditLedger.findMany({
        where: { consumer_id: tenant.consumer.id },
        orderBy: { id: 'asc' },
      })
    ).map((row) => row.kind);
  const queueOn = () => {
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    return jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
  };

  // ---------------------------------------------------------------- credit

  it('[BE-SMS-100] {SmsCreditService.credit} (happy-path) a top-up raises the balance and writes one ledger row with the reference and the admin', async () => {
    const admin = await createAdmin(db);
    const { entry, replayed } = await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: 50_000,
      kind: 'TOPUP',
      reference: ' bank TT-1 ',
      note: 'first load',
      actorAdminId: admin.id,
    });
    expect(replayed).toBe(false);
    expect(entry).toMatchObject({
      kind: 'TOPUP',
      delta_poisha: 50_000,
      balance_after_poisha: 50_000,
      reference: 'bank TT-1',
      note: 'first load',
      actor_admin_id: admin.id,
    });
    expect(await balance()).toBe(50_000);
    const audit = await db.smsAdminAudit.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'credit.topup',
      actor_admin_id: admin.id,
      consumer_id: tenant.consumer.id,
    });
  });

  it('[BE-SMS-101] {SmsCreditService.credit} (failure) bad amounts, a top-up without a reference, an unknown shop and taking more than the shop has are refused', async () => {
    const base = { consumerId: tenant.consumer.id, kind: 'TOPUP' as const };
    await expect(
      credit.credit({ ...base, amountPoisha: 0, reference: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      credit.credit({ ...base, amountPoisha: 1.5, reference: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      credit.credit({ ...base, amountPoisha: -5, reference: 'x' }),
    ).rejects.toThrow('Only an adjustment');
    await expect(
      credit.credit({ ...base, amountPoisha: 100, reference: '  ' }),
    ).rejects.toThrow('payment reference');
    await expect(
      credit.credit({ ...base, amountPoisha: 3_000_000_000, reference: 'x' }),
    ).rejects.toThrow('too large');
    await expect(
      credit.credit({
        ...base,
        consumerId: 999_999,
        amountPoisha: 100,
        reference: 'x',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await topUp(1000);
    await expect(
      credit.credit({ ...base, kind: 'ADJUSTMENT', amountPoisha: -1001 }),
    ).rejects.toThrow('below zero');
    await expect(
      credit.credit({ ...base, amountPoisha: 1_999_999_500, reference: 'x' }),
    ).rejects.toThrow('largest amount');
    expect(await balance()).toBe(1000);
    expect(await ledgerKinds()).toEqual(['TOPUP']);
  });

  it('[BE-SMS-102] {SmsCreditService.credit} a repeated idempotency key credits once and returns the first entry; an adjustment can take credit away', async () => {
    const input = {
      consumerId: tenant.consumer.id,
      amountPoisha: 700,
      kind: 'TOPUP' as const,
      reference: 'inv-9',
      idempotencyKey: 'admin:1:abc',
    };
    const first = await credit.credit(input);
    const second = await credit.credit(input);
    expect(second.replayed).toBe(true);
    expect(second.entry.id).toBe(first.entry.id);
    expect(await balance()).toBe(700);
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: -200,
      kind: 'ADJUSTMENT',
      note: 'correction',
      actorAdminId: null,
    });
    expect(await balance()).toBe(500);
  });

  it('[BE-SMS-103] {SmsCreditService.statement} pages newest first with a keyset cursor and never shows another shop', async () => {
    const other = await createTenant(db);
    await topUp(100, other.consumer.id);
    for (let i = 1; i <= 5; i++) await topUp(i * 100);
    const page1 = await credit.statement(tenant.consumer.id, { take: 2 });
    expect(page1.entries.map((e) => e.deltaPoisha)).toEqual([500, 400]);
    expect(page1.nextBefore).not.toBeNull();
    const page2 = await credit.statement(tenant.consumer.id, {
      take: 2,
      before: BigInt(page1.nextBefore as string),
    });
    expect(page2.entries.map((e) => e.deltaPoisha)).toEqual([300, 200]);
    const last = await credit.statement(tenant.consumer.id, {
      take: 5,
      before: BigInt(page2.nextBefore as string),
    });
    expect(last.entries.map((e) => e.deltaPoisha)).toEqual([100]);
    expect(last.nextBefore).toBeNull();
    expect(
      (await credit.statement(other.consumer.id)).entries.map(
        (e) => e.deltaPoisha,
      ),
    ).toEqual([100]);
    expect(
      (await credit.statement(tenant.consumer.id, { take: 0 })).entries,
    ).toHaveLength(1);
  });

  it('[BE-SMS-104] {SmsCreditService.verifyLedger} finds a balance the ledger does not explain, and the ledger and the audit cannot be edited', async () => {
    await topUp(1000);
    await expect(
      db.$executeRawUnsafe(`UPDATE credit_ledger SET delta_poisha = 1`),
    ).rejects.toThrow('append-only');
    await expect(
      db.$executeRawUnsafe(`UPDATE sms_admin_audit SET action = 'x'`),
    ).resolves.toBe(0);
    await db.smsAdminAudit.create({ data: { action: 'a', details: {} } });
    await expect(
      db.$executeRawUnsafe(`UPDATE sms_admin_audit SET action = 'x'`),
    ).rejects.toThrow('append-only');
    const where = {
      consumer_id_channel: {
        consumer_id: tenant.consumer.id,
        channel: 'SMS' as const,
      },
    };
    await db.creditBalance.update({ where, data: { balance_poisha: 999 } });
    expect(await credit.verifyLedger(tenant.consumer.id)).toEqual([
      expect.objectContaining({ balance_poisha: 999, ledger_balance: 1000 }),
    ]);
    expect(await credit.verifyLedger(999_999)).toEqual([]);
    await db.creditBalance.update({ where, data: { balance_poisha: 1000 } });
  });

  it('[BE-SMS-107] {ConsumerPurgeService.purge} erasing a shop also erases its credit, ledger, messages, prices, switches and audit, and touches no other shop', async () => {
    const admin = await createAdmin(db);
    const other = await createTenant(db);
    await topUp(1000);
    await topUp(500, other.consumer.id);
    await send();
    await pricing.setOverride(
      tenant.consumer.id,
      'MASKED_PROMOTIONAL',
      1,
      1,
      admin.id,
    );
    await controls.setShop(tenant.consumer.id, true, 'x', admin.id);
    await pricing.setPrice('MASKED_PROMOTIONAL', 61, 6, admin.id);
    await context.moduleRef
      .get(ConsumerPurgeService, { strict: false })
      .purge(tenant.consumer.id, tenant.consumer.subdomain);
    const mine = { where: { consumer_id: tenant.consumer.id } };
    expect(
      await Promise.all([
        db.creditBalance.count(mine),
        db.creditLedger.count(mine),
        db.smsMessage.count(mine),
        db.smsPriceOverride.count(mine),
        db.smsShopControl.count(mine),
        db.smsAdminAudit.count(mine),
      ]),
    ).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await balance(other.consumer.id)).toBe(500);
    expect(await db.smsPrice.count()).toBe(4);
    // the platform-wide audit row (a price change, no shop) stays
    expect(
      await db.smsAdminAudit.count({ where: { action: 'price.set' } }),
    ).toBe(1);
  });

  it('[BE-SMS-105] the database refuses a negative balance, a negative reservation, a second control row and a negative price', async () => {
    await topUp(1000);
    const where = {
      consumer_id_channel: {
        consumer_id: tenant.consumer.id,
        channel: 'SMS' as const,
      },
    };
    await expect(
      db.creditBalance.update({ where, data: { balance_poisha: -1 } }),
    ).rejects.toThrow();
    await expect(
      db.creditBalance.update({ where, data: { reserved_poisha: -1 } }),
    ).rejects.toThrow();
    await expect(
      db.smsPlatformControl.create({ data: { id: 2 } }),
    ).rejects.toThrow();
    await expect(
      db.smsPrice.update({
        where: { route: 'MASKED_PROMOTIONAL' },
        data: { price_poisha: -1 },
      }),
    ).rejects.toThrow();
  });

  it('[BE-SMS-106] {SmsCreditService.setLowBalanceThreshold} {SmsCreditService.balance} changes the alert level (default ৳100); a bad level is refused', async () => {
    expect(await credit.balance(tenant.consumer.id)).toMatchObject({
      lowBalanceThresholdPoisha: 10_000,
      low: true,
    });
    const view = await credit.setLowBalanceThreshold(tenant.consumer.id, 500);
    expect(view).toMatchObject({ lowBalanceThresholdPoisha: 500, low: true });
    await expect(
      credit.setLowBalanceThreshold(tenant.consumer.id, -1),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      credit.setLowBalanceThreshold(tenant.consumer.id, 1.5),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // ---------------------------------------------------------------- pricing

  it('[BE-SMS-110] {SmsPricingService.priceTable} {SmsPricingService.priceFor} {SmsPricingService.setOverride} {SmsPricingService.clearOverride} lists the four routes with price, platform fee and unit price; a shop price replaces the table price', async () => {
    const table = await pricing.priceTable();
    expect(table.map((p) => [p.route, p.unitPoisha])).toEqual([
      ['MASKED_TRANSACTIONAL', 66],
      ['MASKED_PROMOTIONAL', 66],
      ['NONMASKED_TRANSACTIONAL', 46],
      ['NONMASKED_PROMOTIONAL', 31],
    ]);
    const admin = await createAdmin(db);
    await pricing.setOverride(
      tenant.consumer.id,
      'NONMASKED_PROMOTIONAL',
      20,
      5,
      admin.id,
    );
    const own = await pricing.priceTable(tenant.consumer.id);
    expect(own.find((p) => p.route === 'NONMASKED_PROMOTIONAL')).toMatchObject({
      unitPoisha: 25,
      overridden: true,
    });
    expect(
      (await pricing.priceFor(tenant.consumer.id, 'MASKED_PROMOTIONAL'))
        .overridden,
    ).toBe(false);
    await pricing.clearOverride(
      tenant.consumer.id,
      'NONMASKED_PROMOTIONAL',
      admin.id,
    );
    await pricing.clearOverride(
      tenant.consumer.id,
      'NONMASKED_PROMOTIONAL',
      admin.id,
    );
    expect(
      (await pricing.priceFor(tenant.consumer.id, 'NONMASKED_PROMOTIONAL'))
        .unitPoisha,
    ).toBe(31);
    expect((await db.smsAdminAudit.findMany()).map((r) => r.action)).toEqual([
      'price.override.set',
      'price.override.clear',
    ]);
  });

  it('[BE-SMS-111] {SmsPricingService.setPrice} (happy-path) changes a price and records who changed it and from what; bad prices are refused (failure)', async () => {
    const admin = await createAdmin(db);
    const changed = await pricing.setPrice(
      'MASKED_PROMOTIONAL',
      55,
      6,
      admin.id,
    );
    expect(changed).toMatchObject({ pricePoisha: 55, unitPoisha: 61 });
    const audit = await db.smsAdminAudit.findFirstOrThrow();
    expect(audit).toMatchObject({
      action: 'price.set',
      actor_admin_id: admin.id,
    });
    expect(audit.details).toMatchObject({
      route: 'MASKED_PROMOTIONAL',
      from: { price_poisha: 60 },
      to: { price_poisha: 55 },
    });
    await expect(
      pricing.setPrice('MASKED_PROMOTIONAL', -1, 0, admin.id),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pricing.setPrice('MASKED_PROMOTIONAL', 1.5, 0, admin.id),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pricing.setPrice('MASKED_PROMOTIONAL', 1, 100_001, admin.id),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pricing.setOverride(
        tenant.consumer.id,
        'MASKED_PROMOTIONAL',
        -2,
        0,
        admin.id,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[BE-SMS-112] {SmsPricingService.quote} counts segments and multiplies by the unit price; a missing price row is reported', async () => {
    const english = await pricing.quote(
      tenant.consumer.id,
      'NONMASKED_TRANSACTIONAL',
      'a'.repeat(161),
    );
    expect(english).toMatchObject({
      encoding: 'GSM-7',
      segments: 2,
      unitPoisha: 46,
      totalPoisha: 92,
    });
    const bangla = await pricing.quote(
      tenant.consumer.id,
      'MASKED_PROMOTIONAL',
      'আপনার অর্ডার তৈরি হয়েছে',
    );
    expect(bangla).toMatchObject({
      encoding: 'UCS-2',
      segments: 1,
      totalPoisha: 66,
    });
    await db.smsPrice.delete({ where: { route: 'MASKED_PROMOTIONAL' } });
    await expect(pricing.priceTable()).rejects.toThrow(
      'No SMS price is set for MASKED_PROMOTIONAL',
    );
  });

  // ---------------------------------------------------------------- pipeline

  it('[BE-SMS-120] {SmsService.send} (happy-path) reserves, sends, then confirms with the real sms_Count; trxnId, trackingId, sms_Count and lang_Type are stored', async () => {
    await topUp(1000);
    const outcome = await send();
    expect(outcome).toMatchObject({
      status: 'accepted',
      messageStatus: 'SENT',
    });
    const row = await message(idOf(outcome));
    expect(row).toMatchObject({
      status: 'SENT',
      route: 'NONMASKED_TRANSACTIONAL',
      to_number: NORMALIZED,
      sender_id: 'PosBuzz',
      provider: 'mock',
      segments_estimated: 1,
      sms_count: 1,
      lang_type: 'English',
      charged_poisha: 46,
      reserved_poisha: 0,
      unit_price_poisha: 46,
    });
    expect(row.trxn_id).toMatch(/^mock-trx-/);
    expect(row.tracking_id).toMatch(/^mock-trk-/);
    expect(row.sent_at).not.toBeNull();
    expect(provider.sent).toHaveLength(1);
    expect(provider.lastTo(NORMALIZED)).toMatchObject({
      transactionType: 'T',
      call: 'one',
    });
    expect(await balance()).toBe(954);
    expect(await ledgerKinds()).toEqual(['TOPUP', 'RESERVE', 'CONFIRM']);
  });

  it('[BE-SMS-121] {SmsService.processMessage} the real sms_Count is the truth: more segments are charged, fewer are refunded', async () => {
    await topUp(1000);
    provider.smsCountOverride = 3;
    const more = await send();
    expect(await message(idOf(more))).toMatchObject({
      sms_count: 3,
      charged_poisha: 138,
    });
    expect(await balance()).toBe(862);
    provider.smsCountOverride = 1;
    const fewer = await send({ body: 'ক'.repeat(140) }); // estimated 3 segments, billed 1
    expect(await message(idOf(fewer))).toMatchObject({
      segments_estimated: 3,
      sms_count: 1,
      charged_poisha: 46,
    });
    expect(await balance()).toBe(816);
  });

  it('[BE-SMS-122] {SmsCreditService.confirm} (failure) when MiMSMS bills more than the shop can pay, the charge stops at zero and the shortfall is recorded', async () => {
    await topUp(46);
    provider.smsCountOverride = 4;
    const outcome = await send();
    const row = await message(idOf(outcome));
    expect(row).toMatchObject({ status: 'SENT', charged_poisha: 46 });
    expect(row.error).toContain('balance too low');
    expect(await balance()).toBe(0);
    const confirm = await db.creditLedger.findFirstOrThrow({
      where: { kind: 'CONFIRM' },
    });
    expect(confirm.note).toContain('could not cover');
  });

  it('[BE-SMS-123] {SmsService.send} (failure) stop at zero: with too little balance nothing is sent or charged and the log says "Not sent: no balance"', async () => {
    await topUp(45);
    const outcome = await send();
    expect(outcome).toMatchObject({
      status: 'no_balance',
      neededPoisha: 46,
      availablePoisha: 45,
    });
    const row = await message(idOf(outcome));
    expect(row).toMatchObject({
      status: 'NO_BALANCE',
      error: 'Not sent: no balance',
      reserved_poisha: 0,
    });
    expect(provider.sent).toHaveLength(0);
    expect(await balance()).toBe(45);
    expect(await ledgerKinds()).toEqual(['TOPUP']);
    // a shop that was never credited has no balance row at all: same answer
    const fresh = await createTenant(db);
    expect(await send({ consumerId: fresh.consumer.id })).toMatchObject({
      status: 'no_balance',
      availablePoisha: 0,
    });
  });

  it('[BE-SMS-124] {SmsCreditService.reserve} the balance is a conditional update: five parallel sends against credit for two accept exactly two and never overdraw', async () => {
    await topUp(100);
    const results = await Promise.all(Array.from({ length: 5 }, () => send()));
    expect(results.map((r) => r.status).sort()).toEqual([
      'accepted',
      'accepted',
      'no_balance',
      'no_balance',
      'no_balance',
    ]);
    expect(await balance()).toBe(8);
    expect(provider.sent).toHaveLength(2);
  });

  it('[BE-SMS-125] {SmsService.processMessage} (failure) a rejection by MiMSMS releases the reservation: the shop pays nothing', async () => {
    await topUp(1000);
    provider.failNext = new SmsSendError('Invalid sender id', 'rejected');
    const outcome = await send();
    expect(outcome).toMatchObject({
      status: 'accepted',
      messageStatus: 'REJECTED',
    });
    expect(await message(idOf(outcome))).toMatchObject({
      status: 'REJECTED',
      error: 'Invalid sender id',
      reserved_poisha: 0,
      charged_poisha: 0,
    });
    expect(await balance()).toBe(1000);
    expect(await ledgerKinds()).toEqual(['TOPUP', 'RESERVE', 'RELEASE']);
  });

  it('[BE-SMS-126] {SmsService.processMessage} (failure) a timeout is UNKNOWN: it is not retried, the credit stays reserved, and nothing is resent', async () => {
    await topUp(1000);
    provider.unknownAfterSend = true;
    const outcome = await send();
    expect(outcome).toMatchObject({ messageStatus: 'UNKNOWN' });
    const id = idOf(outcome);
    expect(await message(id)).toMatchObject({
      status: 'UNKNOWN',
      reserved_poisha: 46,
      attempts: 1,
    });
    expect(await balance()).toBe(954);
    expect((await credit.balance(tenant.consumer.id)).reservedPoisha).toBe(46);
    // a second delivery of the job finds the message already claimed: nothing is sent again
    expect(await sms.processMessage(id)).toEqual({ result: 'skipped' });
    expect(provider.sent).toHaveLength(1);
    // a provider error that is not an SmsSendError is also treated as unknown
    provider.unknownAfterSend = false;
    provider.failNext = new Error('socket hang up') as SmsSendError;
    expect(await send()).toMatchObject({ messageStatus: 'UNKNOWN' });
  });

  it('[BE-SMS-127] {SmsService.processMessage} (failure) a request that never reached MiMSMS is retried by the queue, and released after the last attempt', async () => {
    await topUp(1000);
    const enqueue = queueOn();
    const outcome = await send({ idempotencyKey: 'invoice:1:sms' });
    expect(outcome).toMatchObject({
      status: 'accepted',
      messageStatus: 'QUEUED',
    });
    expect(enqueue).toHaveBeenCalledWith(
      'sms.transactional',
      'send',
      { message_id: idOf(outcome) },
      { idempotencyKey: 'invoice:1:sms' },
    );
    const id = idOf(outcome);
    provider.failNext = new SmsSendError('refused', 'transient');
    await expect(
      sms.processMessage(id, { lastAttempt: false }),
    ).rejects.toMatchObject({ kind: 'transient' });
    expect(await message(id)).toMatchObject({
      status: 'QUEUED',
      attempts: 1,
      reserved_poisha: 46,
    });
    provider.failNext = new SmsSendError('refused', 'transient');
    await expect(
      sms.processMessage(id, { lastAttempt: true }),
    ).rejects.toBeInstanceOf(SmsSendError);
    expect(await message(id)).toMatchObject({
      status: 'FAILED',
      reserved_poisha: 0,
    });
    expect(await balance()).toBe(1000);
    expect(provider.sent).toHaveLength(0);
  });

  it('[BE-SMS-128] {SmsService.processMessage} (happy-path) a queued message is sent by the worker call, and promotional messages use the promotional queue and price', async () => {
    await topUp(1000);
    const enqueue = queueOn();
    const admin = await createAdmin(db);
    const rupkotha = await senders.create(
      { sender: 'RUPKOTHA', masked: true },
      admin.id,
    );
    await senders.assign(
      tenant.consumer.id,
      rupkotha.id,
      { promotional: true },
      admin.id,
    );
    const outcome = await send({ type: 'P' });
    expect(enqueue.mock.calls[0][0]).toBe('sms.promotional');
    const id = idOf(outcome);
    expect(await message(id)).toMatchObject({
      route: 'MASKED_PROMOTIONAL',
      unit_price_poisha: 66,
      transaction_type: 'P',
    });
    expect(await sms.processMessage(id)).toEqual({
      result: 'sent',
      chargedPoisha: 66,
    });
    expect(provider.lastTo(NORMALIZED)).toMatchObject({
      transactionType: 'P',
      senderId: 'RUPKOTHA',
    });
    expect(await balance()).toBe(934);
  });

  it('[BE-SMS-129] {SmsService.send} when adding to the queue fails the message is sent directly instead of being lost', async () => {
    await topUp(1000);
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    jest.spyOn(queue, 'enqueue').mockRejectedValue(new Error('redis down'));
    expect(await send()).toMatchObject({ messageStatus: 'SENT' });
    expect(provider.sent).toHaveLength(1);
  });

  it('[BE-SMS-130] {SmsService.send} the same idempotency key is harmless: a second send, even in parallel, reports the first message and charges once', async () => {
    await topUp(1000);
    const first = await send({ idempotencyKey: 'invoice:7:sms' });
    const again = await send({ idempotencyKey: 'invoice:7:sms' });
    expect(again).toMatchObject({
      status: 'duplicate',
      messageId: idOf(first),
      messageStatus: 'SENT',
    });
    const racing = await Promise.all([
      send({ idempotencyKey: 'invoice:8:sms' }),
      send({ idempotencyKey: 'invoice:8:sms' }),
      send({ idempotencyKey: 'invoice:8:sms' }),
    ]);
    expect(racing.map((r) => r.status).sort()).toEqual([
      'accepted',
      'duplicate',
      'duplicate',
    ]);
    expect(provider.sent).toHaveLength(2);
    expect(await balance()).toBe(1000 - 2 * 46);
    await expect(
      db.smsMessage.create({
        data: {
          consumer_id: tenant.consumer.id,
          idempotency_key: 'invoice:7:sms',
          route: 'NONMASKED_TRANSACTIONAL',
          transaction_type: 'T',
          sender_id: 'x',
          to_number: NORMALIZED,
          body: 'x',
          encoding: 'GSM-7',
          segments_estimated: 1,
          unit_price_poisha: 1,
        },
      }),
    ).rejects.toThrow();
  });

  it('[BE-SMS-131] {SmsService.send} a number that is not a Bangladeshi mobile, or no provider, sends and charges nothing', async () => {
    await topUp(1000);
    expect(await send({ to: '+441234567890' })).toEqual({
      status: 'invalid_number',
    });
    expect(await db.smsMessage.count()).toBe(0);
    const none = new SmsService(
      null,
      context.moduleRef.get(ConfigService, { strict: false }),
      context.moduleRef.get(PrismaService, { strict: false }),
      queue,
      pricing,
      credit,
      controls,
      senders,
      compliance,
      limiter,
    );
    expect(none.isConfigured()).toBe(false);
    expect(await none.providerBalance()).toBeNull();
    expect(
      await none.send({
        consumerId: tenant.consumer.id,
        to: NUMBER,
        body: 'x',
        type: 'T',
        idempotencyKey: key(),
      }),
    ).toEqual({ status: 'no_provider' });
    expect(await none.processMessage('1')).toEqual({ result: 'skipped' });
    expect(await balance()).toBe(1000);
  });

  it('[BE-SMS-132] {SmsService.providerBalance} {SmsService.isConfigured} reads the master balance from the provider', async () => {
    provider.balancePoisha = 123_400;
    expect(sms.isConfigured()).toBe(true);
    expect(await sms.providerBalance()).toMatchObject({
      balancePoisha: 123_400,
    });
  });

  it('[BE-SMS-133] {SmsService.processMessage} (failure) a recipient MiMSMS refuses inside an accepted call releases the credit', async () => {
    await topUp(1000);
    jest.spyOn(provider, 'sendOne').mockResolvedValue({
      trxnId: 'T9',
      accepted: [],
      rejected: [{ to: NORMALIZED, error: 'Number blocked' }],
    });
    const outcome = await send();
    expect(await message(idOf(outcome))).toMatchObject({
      status: 'REJECTED',
      error: 'Number blocked',
      trxn_id: 'T9',
    });
    jest
      .spyOn(provider, 'sendOne')
      .mockResolvedValue({ trxnId: null, accepted: [], rejected: [] });
    const silent = await send();
    expect(await message(idOf(silent))).toMatchObject({
      error: 'MiMSMS did not accept the number',
    });
    expect(await balance()).toBe(1000);
  });

  // ---------------------------------------------------------------- kill switches

  it('[BE-SMS-140] {SmsControlsService.check} {SmsControlsService.setShop} {SmsControlsService.shop} (happy-path) a paused shop sends nothing and pays nothing, other shops are unaffected, and un-pausing restores it', async () => {
    const admin = await createAdmin(db);
    const other = await createTenant(db);
    await topUp(1000);
    await topUp(1000, other.consumer.id);
    await controls.setShop(
      tenant.consumer.id,
      true,
      'Spam complaint',
      admin.id,
    );
    expect(await send()).toEqual({
      status: 'blocked',
      scope: 'shop',
      reason: 'Spam complaint',
    });
    expect(await send({ consumerId: other.consumer.id })).toMatchObject({
      messageStatus: 'SENT',
    });
    expect(await balance()).toBe(1000);
    await controls.setShop(tenant.consumer.id, false, null, admin.id);
    expect(await send()).toMatchObject({ messageStatus: 'SENT' });
    expect(await controls.shop(tenant.consumer.id)).toEqual({
      paused: false,
      reason: null,
    });
    await controls.setShop(tenant.consumer.id, true, null, admin.id);
    expect(await send()).toMatchObject({
      reason: 'SMS is paused for this shop.',
    });
    expect(
      (await db.smsAdminAudit.findMany()).filter(
        (r) => r.action === 'control.shop',
      ),
    ).toHaveLength(3);
  });

  it('[BE-SMS-141] {SmsControlsService.setPlatform} {SmsControlsService.platform} {SmsControlsService.platformBlock} (happy-path) pausing promotional leaves transactional running; pausing transactional stops everything', async () => {
    const admin = await createAdmin(db);
    await topUp(1000);
    expect(await controls.platform()).toEqual({
      promotionalPaused: false,
      transactionalPaused: false,
      reason: null,
    });
    await controls.setPlatform(
      { promotionalPaused: true, reason: 'MiMSMS maintenance' },
      admin.id,
    );
    expect(await send({ type: 'P' })).toEqual({
      status: 'blocked',
      scope: 'platform',
      reason: 'MiMSMS maintenance',
    });
    expect(await send({ type: 'T' })).toMatchObject({ messageStatus: 'SENT' });
    await controls.setPlatform({ transactionalPaused: true }, admin.id);
    expect(await send({ type: 'T' })).toMatchObject({ status: 'blocked' });
    await controls.setPlatform(
      { promotionalPaused: false, transactionalPaused: false, reason: null },
      admin.id,
    );
    expect(await send({ type: 'P' })).toMatchObject({ messageStatus: 'SENT' });
    expect(await controls.platformBlock('P')).toEqual({ blocked: false });
    await controls.setPlatform({ transactionalPaused: true }, admin.id);
    expect(await controls.platformBlock('T')).toMatchObject({
      reason: 'SMS sending is paused.',
    });
  });

  it('[BE-SMS-142] {SmsService.processMessage} a switch turned on after the job was queued still stops it: a platform pause holds the job, a shop pause fails it and releases the credit', async () => {
    const admin = await createAdmin(db);
    await topUp(1000);
    queueOn();
    const id = idOf(await send());
    await controls.setPlatform({ transactionalPaused: true }, admin.id);
    expect(await sms.processMessage(id)).toEqual({ result: 'paused' });
    expect(await message(id)).toMatchObject({
      status: 'QUEUED',
      reserved_poisha: 46,
    });
    await controls.setPlatform({ transactionalPaused: false }, admin.id);
    await controls.setShop(tenant.consumer.id, true, null, admin.id);
    expect(await sms.processMessage(id)).toEqual({ result: 'blocked' });
    expect(await message(id)).toMatchObject({
      status: 'BLOCKED',
      reserved_poisha: 0,
    });
    expect(await balance()).toBe(1000);
    expect(provider.sent).toHaveLength(0);
  });

  // ---------------------------------------------------------------- low balance and free credit

  it('[BE-SMS-150] {SmsCreditService.reserve} the low-balance event fires once when the balance falls below the threshold and again only after a top-up lifted it', async () => {
    await topUp(20_000);
    await credit.setLowBalanceThreshold(tenant.consumer.id, 19_950);
    const events = () =>
      db.outboxEvent.findMany({ where: { event_type: 'sms.balance_low' } });
    await send(); // 20000 - 46 = 19954: not below
    expect(await events()).toHaveLength(0);
    await send(); // 19908: below
    const [event] = await events();
    expect(event.payload).toEqual({
      channel: 'SMS',
      balance_poisha: 19_908,
      threshold_poisha: 19_950,
    });
    expect(event.consumer_id).toBe(tenant.consumer.id);
    await send();
    expect(await events()).toHaveLength(1);
    await topUp(1000); // back above: re-armed
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: -5000,
      kind: 'ADJUSTMENT',
    });
    await send();
    expect(await events()).toHaveLength(2);
    // an adjustment that takes the balance below also fires it
    await topUp(20_000);
    const before = (await events()).length;
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: -30_000,
      kind: 'ADJUSTMENT',
    });
    expect((await events()).length).toBe(before + 1);
  });

  it('[BE-SMS-151] {SmsCreditService.release} a release that lifts the balance back above the threshold re-arms the alert', async () => {
    await topUp(10_040);
    await credit.setLowBalanceThreshold(tenant.consumer.id, 10_000);
    provider.failNext = new SmsSendError('bad', 'rejected');
    await send(); // reserve 46 -> 9994 (event), release -> 10040 (re-armed)
    const row = await db.creditBalance.findFirstOrThrow({
      where: { consumer_id: tenant.consumer.id },
    });
    expect(row.low_balance_notified_at).toBeNull();
    expect(
      await db.outboxEvent.count({ where: { event_type: 'sms.balance_low' } }),
    ).toBe(1);
  });

  it('[BE-SMS-160] {SmsFreeCreditService.grantForShop} (happy-path) a plan with free monthly credit grants N SMS at the non-masked promotional price once a month', async () => {
    await db.planFeature.createMany({
      data: [
        { plan_id: tenant.plan.id, feature_key: 'messaging.sms' },
        {
          plan_id: tenant.plan.id,
          feature_key: 'messaging.monthly_free_credit',
          limit_value: 100,
        },
      ],
    });
    expect(await freeCredit.grantForShop(tenant.consumer.id, '2026-11')).toBe(
      3100,
    );
    expect(await freeCredit.grantForShop(tenant.consumer.id, '2026-11')).toBe(
      0,
    );
    expect(await balance()).toBe(3100);
    expect(await freeCredit.grantForShop(tenant.consumer.id, '2026-12')).toBe(
      3100,
    );
    const entry = await db.creditLedger.findFirstOrThrow({
      where: { kind: 'FREE_MONTHLY' },
      orderBy: { id: 'asc' },
    });
    expect(entry.idempotency_key).toBe(`free:${tenant.consumer.id}:2026-11`);
    expect(entry.note).toContain('100 SMS');
  });

  it('[BE-SMS-161] {SmsFreeCreditService.grantForAllShops} (failure) shops without the feature, without a limit or without SMS get nothing, and one failing shop does not stop the rest', async () => {
    await db.planFeature.createMany({
      data: [
        { plan_id: tenant.plan.id, feature_key: 'messaging.sms' },
        {
          plan_id: tenant.plan.id,
          feature_key: 'messaging.monthly_free_credit',
          limit_value: 10,
        },
      ],
    });
    const noFeature = await createTenant(db);
    const noLimit = await createTenant(db);
    await db.planFeature.createMany({
      data: [
        { plan_id: noLimit.plan.id, feature_key: 'messaging.sms' },
        {
          plan_id: noLimit.plan.id,
          feature_key: 'messaging.monthly_free_credit',
        },
      ],
    });
    const noSms = await createTenant(db);
    await db.planFeature.create({
      data: {
        plan_id: noSms.plan.id,
        feature_key: 'messaging.monthly_free_credit',
        limit_value: 5,
      },
    });
    const free = await createTenant(db);
    await db.planFeature.createMany({
      data: [
        { plan_id: free.plan.id, feature_key: 'messaging.sms' },
        {
          plan_id: free.plan.id,
          feature_key: 'messaging.monthly_free_credit',
          limit_value: 10,
        },
      ],
    });
    await db.smsPrice.update({
      where: { route: 'NONMASKED_PROMOTIONAL' },
      data: { price_poisha: 0, platform_fee_poisha: 0 },
    });
    expect(await freeCredit.grantForShop(tenant.consumer.id, '2026-11')).toBe(
      0,
    );
    await db.smsPrice.update({
      where: { route: 'NONMASKED_PROMOTIONAL' },
      data: { price_poisha: 25, platform_fee_poisha: 6 },
    });
    const spy = jest.spyOn(freeCredit, 'grantForShop');
    spy.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    expect(await freeCredit.grantForAllShops('2026-11')).toEqual({
      granted: 1,
      failed: 1,
    });
    spy.mockRestore();
    expect(await freeCredit.grantForAllShops('2026-11')).toEqual({
      granted: 1,
      failed: 0,
    });
    expect(await balance(noFeature.consumer.id)).toBe(0);
    expect(await balance(noLimit.consumer.id)).toBe(0);
    expect(await balance(noSms.consumer.id)).toBe(0);
    expect(await balance(free.consumer.id)).toBe(310);
  });

  it('[BE-SMS-162] {SmsFreeCreditService.grantForShop} the month is the Dhaka calendar month', () => {
    expect(dhakaMonth(new Date('2026-11-30T17:59:00Z'))).toBe('2026-11');
    expect(dhakaMonth(new Date('2026-11-30T18:01:00Z'))).toBe('2026-12');
  });
});

describe('SMS: HTTP routes and permissions (real Postgres)', () => {
  const db = getPrisma();
  const provider = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let tenant: Awaited<ReturnType<typeof createTenant>>;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, provider]] });
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    provider.reset();
    await seedPermissionCatalog(db);
    await seedSmsPrices(db);
    tenant = await createTenant(db);
    await context.app
      .get(
        (await import('../../src/common/features/feature-cache')).FEATURE_CACHE,
        { strict: false },
      )
      .clear();
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  /** The plan holds the SMS feature and the messaging permissions (INV-23 requires both) */
  const enableSms = async (t: typeof tenant) => {
    await db.planFeature.create({
      data: { plan_id: t.plan.id, feature_key: 'messaging.sms' },
    });
    const permissions = await db.permission.findMany({
      where: { action: { startsWith: 'messaging.' } },
    });
    await db.planPermission.createMany({
      data: permissions.map((p) => ({
        plan_id: t.plan.id,
        permission_id: p.id,
      })),
    });
  };
  const admin = (actions?: AdminPermission[]) => createAdmin(db, {}, actions);
  const asShop = async (permissions: string[], t = tenant) =>
    api(context.app).as(await t.user(permissions as never[]));

  it('[BE-SMS-170] admin routes need the super-admin `messaging` permission: 401 anonymous, 403 without it, 401 for a shop user', async () => {
    const allowed = await admin();
    const without = await admin([AdminPermission.show_consumers]);
    const http = api(context.app);
    for (const path of [
      '/admin/messaging/prices',
      '/admin/messaging/controls',
      '/admin/messaging/audit',
    ]) {
      expect((await http.asAdmin(allowed).get(path)).status).toBe(200);
      expect((await http.asAdmin(without).get(path)).status).toBe(403);
      expect((await http.anonymous().get(path)).status).toBe(401);
      expect((await http.as(tenant.adminUser).get(path)).status).toBe(401);
    }
  });

  it('[BE-SMS-171] the super-admin price table: read, set, per-shop override, clear; bad input is a readable 400', async () => {
    const http = api(context.app).asAdmin(await admin());
    const prices = await http.get('/admin/messaging/prices');
    expect(prices.body).toHaveLength(4);
    const set = await http.put('/admin/messaging/prices/MASKED_PROMOTIONAL', {
      price_poisha: 58,
      platform_fee_poisha: 6,
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      route: 'MASKED_PROMOTIONAL',
      unitPoisha: 64,
    });
    expect(
      (
        await http.put('/admin/messaging/prices/NOPE', {
          price_poisha: 1,
          platform_fee_poisha: 1,
        })
      ).status,
    ).toBe(400);
    const bad = await http.put('/admin/messaging/prices/MASKED_PROMOTIONAL', {
      price_poisha: -3,
      platform_fee_poisha: 1,
    });
    expect(bad.status).toBe(400);
    const base = `/admin/messaging/shops/${tenant.consumer.id}/prices`;
    const override = await http.put(`${base}/NONMASKED_PROMOTIONAL`, {
      price_poisha: 10,
      platform_fee_poisha: 2,
    });
    expect(override.body).toMatchObject({ unitPoisha: 12, overridden: true });
    expect(
      (await http.get(base)).body.find(
        (p: { route: string }) => p.route === 'NONMASKED_PROMOTIONAL',
      ),
    ).toMatchObject({ overridden: true });
    expect(
      (await http.delete(`${base}/NONMASKED_PROMOTIONAL`)).body,
    ).toMatchObject({ unitPoisha: 31, overridden: false });
  });

  it('[BE-SMS-172] manual crediting over HTTP: top-up with a reference, audit trail, idempotent double submit, adjustment, statement and balance', async () => {
    const superAdmin = await admin();
    const http = api(context.app).asAdmin(superAdmin);
    const url = `/admin/messaging/shops/${tenant.consumer.id}`;
    const body = {
      kind: 'TOPUP',
      amount_poisha: 50_000,
      reference: 'bKash 9X',
      note: 'offline',
      idempotency_key: 'click-1',
    };
    const first = await http.post(`${url}/credits`, body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      replayed: false,
      entry: { kind: 'TOPUP', deltaPoisha: 50_000, balanceAfterPoisha: 50_000 },
    });
    const second = await http.post(`${url}/credits`, body);
    expect(second.body.replayed).toBe(true);
    expect((await http.get(`${url}/balance`)).body).toMatchObject({
      balancePoisha: 50_000,
    });
    expect(
      (await http.post(`${url}/credits`, { kind: 'TOPUP', amount_poisha: 100 }))
        .body.message,
    ).toBe(
      'A top-up needs a payment reference (bank, bKash or invoice number).',
    );
    expect(
      (
        await http.post(`${url}/credits`, {
          kind: 'REFUND',
          amount_poisha: 100,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await http.post(`${url}/credits`, {
          kind: 'ADJUSTMENT',
          amount_poisha: -60_000,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await http.post(`/admin/messaging/shops/999999/credits`, {
          kind: 'ADJUSTMENT',
          amount_poisha: 5,
        })
      ).status,
    ).toBe(404);
    const adjust = await http.post(`${url}/credits`, {
      kind: 'ADJUSTMENT',
      amount_poisha: -1000,
      note: 'fix',
    });
    expect(adjust.body.entry.balanceAfterPoisha).toBe(49_000);
    const statement = await http.get(`${url}/statement?take=1`);
    expect(statement.body.entries).toHaveLength(1);
    expect(statement.body.nextBefore).not.toBeNull();
    const next = await http.get(
      `${url}/statement?before=${statement.body.nextBefore}`,
    );
    expect(next.body.entries[0]).toMatchObject({
      kind: 'TOPUP',
      reference: 'bKash 9X',
    });
    const audit = await http.get(
      `/admin/messaging/audit?consumerId=${tenant.consumer.id}`,
    );
    expect(audit.body.map((r: { action: string }) => r.action)).toEqual([
      'credit.adjustment',
      'credit.topup',
    ]);
    expect(audit.body[1].actor_admin_id).toBe(superAdmin.id);
  });

  it('[BE-SMS-173] kill switches over HTTP, the master balance, and the monthly free-credit run', async () => {
    await enableSms(tenant);
    const http = api(context.app).asAdmin(await admin());
    const patched = await http.patch('/admin/messaging/controls', {
      promotional_paused: true,
      reason: 'maintenance',
    });
    expect(patched.body).toEqual({
      promotionalPaused: true,
      transactionalPaused: false,
      reason: 'maintenance',
    });
    expect(
      (await http.get('/admin/messaging/controls')).body.promotionalPaused,
    ).toBe(true);
    expect(
      (
        await http.patch('/admin/messaging/controls', {
          promotional_paused: 'yes',
        })
      ).status,
    ).toBe(400);
    const shop = `/admin/messaging/shops/${tenant.consumer.id}/control`;
    expect(
      (await http.patch(shop, { paused: true, reason: 'abuse' })).body,
    ).toEqual({ paused: true, reason: 'abuse' });
    expect((await http.get(shop)).body.paused).toBe(true);
    provider.balancePoisha = 420_000;
    expect(
      (await http.get('/admin/messaging/provider-balance')).body,
    ).toMatchObject({
      configured: true,
      balance: { balancePoisha: 420_000 },
    });
    await db.planFeature.create({
      data: {
        plan_id: tenant.plan.id,
        feature_key: 'messaging.monthly_free_credit',
        limit_value: 10,
      },
    });
    const run = await http.post('/admin/messaging/free-credit/run', {
      month: '2026-11',
    });
    expect(run.body).toEqual({ granted: 1, failed: 0 });
    expect(
      (
        await http.post('/admin/messaging/free-credit/run', {
          month: '2026-13',
        })
      ).status,
    ).toBe(400);
    expect(
      (await http.post('/admin/messaging/free-credit/run', {})).status,
    ).toBe(201);
  });

  it('[BE-SMS-174] the shop routes need the plan feature `messaging.sms` and their own messaging permission', async () => {
    await enableSms(tenant);
    const view = await asShop(['messaging.view']);
    expect(
      (await view.get('/consumer/messaging/sms/balance')).body,
    ).toMatchObject({
      balancePoisha: 0,
      lowBalanceThresholdPoisha: 10_000,
      low: true,
    });
    expect(
      (await view.get('/consumer/messaging/sms/prices')).body,
    ).toHaveLength(4);
    expect((await view.get('/consumer/messaging/sms/statement')).status).toBe(
      403,
    );
    expect(
      (
        await view.patch('/consumer/messaging/sms/settings', {
          low_balance_threshold_poisha: 5,
        })
      ).status,
    ).toBe(403);
    const billing = await asShop(['messaging.billing']);
    expect(
      (await billing.get('/consumer/messaging/sms/statement')).body,
    ).toEqual({
      entries: [],
      nextBefore: null,
    });
    expect((await billing.get('/consumer/messaging/sms/balance')).status).toBe(
      403,
    );
    const settings = await asShop(['messaging.settings']);
    const changed = await settings.patch('/consumer/messaging/sms/settings', {
      low_balance_threshold_poisha: 2500,
    });
    expect(changed.body).toMatchObject({ lowBalanceThresholdPoisha: 2500 });
    expect(
      (
        await settings.patch('/consumer/messaging/sms/settings', {
          low_balance_threshold_poisha: -5,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api(context.app)
          .anonymous()
          .get('/consumer/messaging/sms/balance')
      ).status,
    ).toBe(401);
    // a shop whose plan lacks the feature gets the plan message
    const plain = await createTenant(db);
    // the plan message comes before the permission check, so a user with no permission at all sees it
    const noFeature = await asShop([], plain);
    const refused = await noFeature.get('/consumer/messaging/sms/balance');
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(
      "Your plan doesn't include SMS messaging.",
    );
  });

  it('[BE-SMS-175] (cross-tenant) a shop sees only its own balance, statement and prices; the quote shows segments and cost', async () => {
    const credit = context.moduleRef.get(SmsCreditService, { strict: false });
    await enableSms(tenant);
    const other = await createTenant(db);
    await enableSms(other);
    await credit.credit({
      consumerId: other.consumer.id,
      amountPoisha: 7777,
      kind: 'TOPUP',
      reference: 'r',
    });
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: 100,
      kind: 'TOPUP',
      reference: 'r',
    });
    await context.moduleRef
      .get(SmsPricingService, { strict: false })
      .setOverride(
        other.consumer.id,
        'NONMASKED_PROMOTIONAL',
        1,
        1,
        (await admin()).id,
      );
    const mine = await asShop(['messaging.view', 'messaging.billing']);
    expect(
      (await mine.get('/consumer/messaging/sms/balance')).body.balancePoisha,
    ).toBe(100);
    expect(
      (await mine.get('/consumer/messaging/sms/statement')).body.entries.map(
        (e: { deltaPoisha: number }) => e.deltaPoisha,
      ),
    ).toEqual([100]);
    expect(
      (await mine.get('/consumer/messaging/sms/prices')).body.some(
        (p: { overridden: boolean }) => p.overridden,
      ),
    ).toBe(false);
    const quote = await mine.post('/consumer/messaging/sms/quote', {
      body: 'আপনার অর্ডার',
      masked: true,
      type: 'T',
    });
    expect(quote.body).toMatchObject({
      route: 'MASKED_TRANSACTIONAL',
      encoding: 'UCS-2',
      segments: 1,
      totalPoisha: 66,
    });
    const defaults = await mine.post('/consumer/messaging/sms/quote', {
      body: 'hello',
    });
    expect(defaults.body).toMatchObject({
      route: 'NONMASKED_PROMOTIONAL',
      totalPoisha: 31,
    });
    expect((await mine.post('/consumer/messaging/sms/quote', {})).status).toBe(
      400,
    );
  });
});
