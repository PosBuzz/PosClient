import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ConfigService } from '../../src/config/config.service';
import { QueueService } from '../../src/queue/queue.service';
import { SmsComplianceService } from '../../src/sms/sms-compliance.service';
import { SmsControlsService } from '../../src/sms/sms-controls.service';
import { SmsCreditService } from '../../src/sms/sms-credit.service';
import { SmsDeliveryService } from '../../src/sms/sms-delivery.service';
import { SmsLogService } from '../../src/sms/sms-log.service';
import {
  SmsMaskingService,
  maskingDocumentFolder,
} from '../../src/sms/sms-masking.service';
import { SmsMonitorService } from '../../src/sms/sms-monitor.service';
import { SmsSenderService } from '../../src/sms/sms-sender.service';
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
const MIN = 60_000;
const idOf = (outcome: unknown) => (outcome as { messageId: string }).messageId;

describe('SMS Step 3b: sender IDs, masking, compliance, delivery reports, message log (real Postgres)', () => {
  const db = getPrisma();
  const provider = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let sms: SmsService;
  let credit: SmsCreditService;
  let controls: SmsControlsService;
  let senders: SmsSenderService;
  let compliance: SmsComplianceService;
  let masking: SmsMaskingService;
  let delivery: SmsDeliveryService;
  let log: SmsLogService;
  let monitor: SmsMonitorService;
  let queue: QueueService;
  let config: ConfigService;
  let prisma: PrismaService;
  let tenant: Awaited<ReturnType<typeof createTenant>>;
  let counter = 0;
  const key = () => `t3b:${++counter}`;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, provider]] });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    sms = get(SmsService);
    credit = get(SmsCreditService);
    controls = get(SmsControlsService);
    senders = get(SmsSenderService);
    compliance = get(SmsComplianceService);
    masking = get(SmsMaskingService);
    delivery = get(SmsDeliveryService);
    log = get(SmsLogService);
    monitor = get(SmsMonitorService);
    queue = get(QueueService);
    config = get(ConfigService);
    prisma = get(PrismaService);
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
    jest.restoreAllMocks();
    expect(await findViolations(db)).toEqual([]);
    expect(await credit.verifyLedger()).toEqual([]);
  });

  const topUp = (amountPoisha: number, consumerId = tenant.consumer.id) =>
    credit.credit({
      consumerId,
      amountPoisha,
      kind: 'TOPUP',
      reference: 'bKash TX1',
      actorAdminId: null,
    });
  const balance = async (consumerId = tenant.consumer.id) =>
    (await credit.balance(consumerId)).balancePoisha;
  const send = (over: Partial<Parameters<SmsService['send']>[0]> = {}) =>
    sms.send({
      consumerId: tenant.consumer.id,
      to: NUMBER,
      body: 'Your invoice is ready',
      type: 'T',
      idempotencyKey: key(),
      ...over,
    });
  const message = (id: string) =>
    db.smsMessage.findUniqueOrThrow({ where: { id: BigInt(id) } });
  const adminId = async () => (await createAdmin(db)).id;
  const queueOff = () => jest.spyOn(queue, 'isEnabled').mockReturnValue(false);
  const doc = (kind: string, consumerId = tenant.consumer.id) => ({
    kind: kind as never,
    url: `https://res.cloudinary.com/demo/image/upload/v1/${maskingDocumentFolder(consumerId)}/${kind}.jpg`,
    public_id: `${maskingDocumentFolder(consumerId)}/${kind}`,
  });
  const allDocs = (consumerId = tenant.consumer.id) =>
    ['TRADE_LICENCE', 'NID_PASSPORT', 'BIN_TIN', 'SIGNED_FORM'].map((kind) =>
      doc(kind, consumerId),
    );

  // ------------------------------------------------------------ sender IDs

  it('[BE-SMS-210] {SmsSenderService.create} {SmsSenderService.list} {SmsSenderService.setActive} (happy-path) the super-admin keeps a list of masked and non-masked IDs, each change audited', async () => {
    const admin = await adminId();
    const masked = await senders.create(
      { sender: ' RUPKOTHA ', masked: true, note: ' brand ' },
      admin,
    );
    const plain = await senders.create(
      { sender: '+8809612345', masked: false, shared: true },
      admin,
    );
    expect(masked).toMatchObject({
      sender: 'RUPKOTHA',
      masked: true,
      shared: false,
      active: true,
      note: 'brand',
    });
    expect(plain).toMatchObject({ sender: '8809612345', shared: true });
    expect((await senders.list()).map((row) => row.sender)).toEqual([
      'RUPKOTHA',
      '8809612345',
    ]);
    expect((await senders.setActive(masked.id, false, admin)).active).toBe(
      false,
    );
    expect((await senders.setActive(masked.id, true, admin)).active).toBe(true);
    expect(
      (await db.smsAdminAudit.findMany()).map((row) => row.action).sort(),
    ).toEqual([
      'sender.create',
      'sender.create',
      'sender.disable',
      'sender.enable',
    ]);
  });

  it('[BE-SMS-211] {SmsSenderService.create} {SmsSenderService.setActive} (failure) bad names, duplicates, shared masked IDs and unknown IDs are refused', async () => {
    const admin = await adminId();
    await expect(
      senders.create({ sender: 'X', masked: true }, admin),
    ).rejects.toThrow('brand name');
    await expect(
      senders.create({ sender: 'has/slash', masked: true }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      senders.create({ sender: 'abc', masked: false }, admin),
    ).rejects.toThrow('5 to 15 digits');
    await expect(
      senders.create({ sender: 'BRAND', masked: true, shared: true }, admin),
    ).rejects.toThrow('cannot be shared');
    await senders.create({ sender: 'BRAND', masked: true }, admin);
    await expect(
      senders.create({ sender: 'BRAND', masked: true }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(senders.setActive(99_999, true, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('[BE-SMS-212] {SmsSenderService.assign} {SmsSenderService.assignIn} {SmsSenderService.unassign} {SmsSenderService.listForShop} (happy-path) an ID is assigned to a shop with one default per type, changed and taken back', async () => {
    const admin = await adminId();
    const a = await senders.create({ sender: 'BRANDA', masked: true }, admin);
    const b = await senders.create({ sender: 'BRANDB', masked: true }, admin);
    const shared = await senders.create(
      { sender: '8801999999', masked: false, shared: true },
      admin,
    );
    const consumerId = tenant.consumer.id;
    await senders.assign(
      consumerId,
      a.id,
      { transactional: true, promotional: true },
      admin,
    );
    const second = await senders.assign(
      consumerId,
      b.id,
      { promotional: true },
      admin,
    );
    const byName = Object.fromEntries(second.map((row) => [row.sender, row]));
    expect(byName.BRANDA).toMatchObject({
      assigned: true,
      defaultTransactional: true,
      defaultPromotional: false,
    });
    expect(byName.BRANDB).toMatchObject({
      assigned: true,
      defaultPromotional: true,
    });
    expect(byName['8801999999']).toMatchObject({
      assigned: false,
      defaultTransactional: false,
    });
    // Changing a flag on an existing assignment keeps the other flag
    const flipped = await senders.assign(
      consumerId,
      a.id,
      { promotional: false },
      admin,
    );
    expect(flipped.find((row) => row.sender === 'BRANDA')).toMatchObject({
      defaultTransactional: true,
    });
    const after = await senders.unassign(consumerId, a.id, admin);
    expect(after.map((row) => row.sender)).toEqual(['BRANDB', '8801999999']);
    expect(shared.shared).toBe(true);
    expect(
      (
        await db.smsAdminAudit.findMany({
          where: { action: 'sender.unassign' },
        })
      ).length,
    ).toBe(1);
  });

  it('[BE-SMS-213] {SmsSenderService.assign} {SmsSenderService.unassign} (failure) unknown shops and IDs, switched-off and shared IDs, a masked ID for a second shop and a missing assignment are refused', async () => {
    const admin = await adminId();
    const masked = await senders.create(
      { sender: 'ONLY1', masked: true },
      admin,
    );
    const off = await senders.create({ sender: 'OFFID', masked: true }, admin);
    await senders.setActive(off.id, false, admin);
    const shared = await senders.create(
      { sender: '8801888888', masked: false, shared: true },
      admin,
    );
    const consumerId = tenant.consumer.id;
    await expect(senders.assign(999_999, masked.id, {}, admin)).rejects.toThrow(
      'Shop not found',
    );
    await expect(
      senders.assign(consumerId, 999_999, {}, admin),
    ).rejects.toThrow('Sender ID not found');
    await expect(senders.assign(consumerId, off.id, {}, admin)).rejects.toThrow(
      'switched off',
    );
    await expect(
      senders.assign(consumerId, shared.id, {}, admin),
    ).rejects.toThrow('shared sender ID');
    await senders.assign(consumerId, masked.id, {}, admin);
    const other = await createTenant(db);
    // A masked ID belongs to one shop only (database rule, reported as a conflict)
    await expect(
      senders.assign(other.consumer.id, masked.id, {}, admin),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      senders.unassign(other.consumer.id, masked.id, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('[BE-SMS-214] {SmsSenderService.resolve} {SmsService.send} a shop sends only from an ID assigned to it (or a shared one); the shop default per type applies; a dev default serves the mock only', async () => {
    queueOff();
    await topUp(10_000);
    const admin = await adminId();
    const rupkotha = await senders.create(
      { sender: 'RUPKOTHA', masked: true },
      admin,
    );
    const promoOnly = await senders.create(
      { sender: 'PROMOID', masked: true },
      admin,
    );
    const consumerId = tenant.consumer.id;
    await senders.assign(
      consumerId,
      rupkotha.id,
      { transactional: true },
      admin,
    );
    await senders.assign(
      consumerId,
      promoOnly.id,
      { promotional: true },
      admin,
    );

    // Someone else's ID, and an ID nobody listed, are refused
    expect(await send({ senderId: 'SOMEONE' })).toEqual({
      status: 'sender_not_allowed',
    });
    const other = await createTenant(db);
    const theirs = await senders.create(
      { sender: 'THEIRS', masked: true },
      admin,
    );
    await senders.assign(other.consumer.id, theirs.id, {}, admin);
    expect(await send({ senderId: 'THEIRS' })).toEqual({
      status: 'sender_not_allowed',
    });

    const t = await send({});
    expect((await message(idOf(t))).sender_id).toBe('RUPKOTHA');
    expect((await message(idOf(t))).route).toBe('MASKED_TRANSACTIONAL');
    const p = await send({ type: 'P', body: 'অফার চলছে', to: '01812345678' });
    expect((await message(idOf(p))).sender_id).toBe('PROMOID');
    const named = await send({ senderId: ' PROMOID ' });
    expect((await message(idOf(named))).sender_id).toBe('PROMOID');

    // A switched-off ID is not usable
    await senders.setActive(rupkotha.id, false, admin);
    expect(await send({ senderId: 'RUPKOTHA' })).toEqual({
      status: 'sender_not_allowed',
    });

    // Direct resolution: no assignment and no shared ID means no sender unless the dev default is given
    expect(await senders.resolve(other.consumer.id + 1, 'T')).toEqual({
      ok: false,
      reason: 'no_sender',
    });
    expect(
      await senders.resolve(other.consumer.id + 1, 'T', undefined, 'Dev'),
    ).toEqual({
      ok: true,
      sender: { id: 'Dev', masked: false },
    });
    const sharedRow = await senders.create(
      { sender: '8801777777', masked: false, shared: true },
      admin,
    );
    expect(await senders.resolve(other.consumer.id + 1, 'P')).toEqual({
      ok: true,
      sender: { id: '8801777777', masked: false },
    });
    expect(
      await senders.resolve(other.consumer.id + 1, 'P', '8801777777'),
    ).toMatchObject({ ok: true });
    expect(sharedRow.shared).toBe(true);
  });

  it('[BE-SMS-215] {SmsService.send} with the mock provider and no assignment the configured dev sender is used, so development keeps working', async () => {
    queueOff();
    await topUp(10_000);
    const outcome = await send({});
    expect((await message(idOf(outcome))).sender_id).toBe(
      config.smsDefaultSenderId,
    );
  });

  // --------------------------------------------------------------- masking

  it('[BE-SMS-220] {SmsMaskingService.submit} {SmsMaskingService.forward} {SmsMaskingService.approve} {SmsMaskingService.getForShop} {SmsMaskingService.listForShop} {SmsMaskingService.getAny} {SmsMaskingService.listAll} (happy-path) request with four documents → forwarded → approved: the brand joins the list and is assigned', async () => {
    const admin = await adminId();
    const created = await masking.submit(tenant.consumer.id, null, {
      brandName: ' Rupkotha ',
      note: ' hello ',
      documents: allDocs(),
    });
    expect(created).toMatchObject({
      brandName: 'Rupkotha',
      status: 'SUBMITTED',
      feePoisha: 0,
      note: 'hello',
    });
    expect(created.documents).toHaveLength(4);
    expect(await masking.listForShop(tenant.consumer.id)).toHaveLength(1);
    expect((await masking.getForShop(tenant.consumer.id, created.id)).id).toBe(
      created.id,
    );
    expect(await masking.listAll('SUBMITTED')).toHaveLength(1);
    expect(await masking.listAll('APPROVED')).toHaveLength(0);

    await expect(masking.approve(created.id, admin)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const forwarded = await masking.forward(created.id, admin, ' sent ');
    expect(forwarded).toMatchObject({ status: 'FORWARDED', adminNote: 'sent' });
    await expect(masking.forward(created.id, admin)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const approved = await masking.approve(created.id, admin, {
      sender: 'Rupkotha BD',
      note: 'ok',
      defaultTransactional: true,
    });
    expect(approved).toMatchObject({
      status: 'APPROVED',
      sender: 'Rupkotha BD',
      adminNote: 'ok',
    });
    expect((await masking.getAny(created.id)).status).toBe('APPROVED');
    const mine = await senders.listForShop(tenant.consumer.id);
    expect(mine).toEqual([
      expect.objectContaining({
        sender: 'Rupkotha BD',
        masked: true,
        defaultTransactional: true,
      }),
    ]);
    expect(
      (await db.smsAdminAudit.findMany()).map((row) => row.action),
    ).toEqual(
      expect.arrayContaining([
        'masking.submit',
        'masking.forward',
        'masking.approve',
        'sender.assign',
      ]),
    );
    // Approval again is closed
    await expect(masking.approve(created.id, admin)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('[BE-SMS-221] {SmsMaskingService.submit} (failure) all four documents, from the shop’s own folder, each once; an existing name or open request is refused; unknown requests are not found', async () => {
    const consumerId = tenant.consumer.id;
    const brandName = 'BrandX';
    await expect(
      masking.submit(consumerId, null, {
        brandName: 'x',
        documents: allDocs(),
      }),
    ).rejects.toThrow('brand name');
    await expect(
      masking.submit(consumerId, null, {
        brandName,
        documents: allDocs().slice(0, 3),
      }),
    ).rejects.toThrow('Missing: SIGNED_FORM');
    await expect(
      masking.submit(consumerId, null, {
        brandName,
        documents: [...allDocs(), doc('BIN_TIN')],
      }),
    ).rejects.toThrow('each document once');
    const other = await createTenant(db);
    await expect(
      masking.submit(consumerId, null, {
        brandName,
        documents: allDocs(other.consumer.id),
      }),
    ).rejects.toThrow('own shop folder');
    const bad = allDocs();
    bad[0] = { ...bad[0], url: 'https://evil.example.com/a.jpg' };
    await expect(
      masking.submit(consumerId, null, { brandName, documents: bad }),
    ).rejects.toThrow('own shop folder');
    const strayRef = allDocs();
    strayRef[0] = { ...strayRef[0], public_id: 'consumers/999/other/x' };
    await expect(
      masking.submit(consumerId, null, { brandName, documents: strayRef }),
    ).rejects.toThrow('does not belong');
    await masking.submit(consumerId, 5, { brandName, documents: allDocs() });
    await expect(
      masking.submit(consumerId, null, { brandName, documents: allDocs() }),
    ).rejects.toBeInstanceOf(ConflictException);
    const admin = await adminId();
    await senders.create({ sender: 'TAKEN', masked: true }, admin);
    await expect(
      masking.submit(other.consumer.id, null, {
        brandName: 'taken',
        documents: allDocs(other.consumer.id),
      }),
    ).rejects.toThrow('already exists');
    await expect(masking.getAny(999_999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      masking.getForShop(other.consumer.id, 1),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('[BE-SMS-222] {SmsMaskingService.fees} {SmsMaskingService.setFee} {SmsMaskingService.submit} {SmsMaskingService.reject} {SmsMaskingService.cancel} the setup fee defaults to 0, is charged through the ledger on submit and returned in full on reject or cancel, once', async () => {
    const admin = await adminId();
    const consumerId = tenant.consumer.id;
    expect(await masking.fees()).toEqual([
      { code: 'MASKING_SETUP', amountPoisha: 0 },
    ]);
    await expect(masking.setFee('NOPE', 1, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      masking.setFee('MASKING_SETUP', -1, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await masking.setFee('MASKING_SETUP', 50_000, admin)).toEqual([
      { code: 'MASKING_SETUP', amountPoisha: 50_000 },
    ]);
    await expect(
      masking.submit(consumerId, null, {
        brandName: 'PAIDONE',
        documents: allDocs(),
      }),
    ).rejects.toThrow('Add SMS credit first');
    expect(await db.smsMaskingRequest.count()).toBe(0);

    await topUp(60_000);
    const first = await masking.submit(consumerId, null, {
      brandName: 'PAIDONE',
      documents: allDocs(),
    });
    expect(first.feePoisha).toBe(50_000);
    expect(await balance()).toBe(10_000);
    // The price is fixed at submit: a later change does not alter what is refunded
    await masking.setFee('MASKING_SETUP', 1, admin);
    const cancelled = await masking.cancel(consumerId, first.id);
    expect(cancelled.status).toBe('CANCELLED');
    expect(await balance()).toBe(60_000);
    await expect(masking.cancel(consumerId, first.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      masking.cancel(consumerId + 1, first.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await balance()).toBe(60_000);

    await masking.setFee('MASKING_SETUP', 20_000, admin);
    const second = await masking.submit(consumerId, null, {
      brandName: 'PAIDONE',
      documents: allDocs(),
    });
    expect(await balance()).toBe(40_000);
    await masking.forward(second.id, admin);
    await expect(masking.cancel(consumerId, second.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(masking.reject(second.id, admin, '  ')).rejects.toThrow(
      'reason',
    );
    const rejected = await masking.reject(second.id, admin, ' not valid ');
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      rejectReason: 'not valid',
    });
    expect(await balance()).toBe(60_000);
    await expect(
      masking.reject(second.id, admin, 'again'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await balance()).toBe(60_000);
    const kinds = (
      await db.creditLedger.findMany({ orderBy: { id: 'asc' } })
    ).map((row) => row.kind);
    expect(kinds).toEqual(['TOPUP', 'FEE', 'FEE_REFUND', 'FEE', 'FEE_REFUND']);
  });

  it('[BE-SMS-223] {SmsCreditService.chargeFee} {SmsCreditService.refundFee} a fee stops at zero, and a refund key cannot be used twice', async () => {
    const consumerId = tenant.consumer.id;
    await topUp(1_000);
    await prisma.$transaction(async (tx) => {
      expect(
        await credit.chargeFee(tx, {
          consumerId,
          amountPoisha: 1_001,
          note: 'x',
          idempotencyKey: 'fee:a',
        }),
      ).toBe(false);
      expect(
        await credit.chargeFee(tx, {
          consumerId,
          amountPoisha: 1_000,
          note: 'x',
          idempotencyKey: 'fee:b',
        }),
      ).toBe(true);
    });
    expect(await balance()).toBe(0);
    const refund = () =>
      prisma.$transaction((tx) =>
        credit.refundFee(tx, {
          consumerId,
          amountPoisha: 1_000,
          note: 'back',
          idempotencyKey: 'fee:b:refund',
        }),
      );
    await refund();
    await expect(refund()).rejects.toBeDefined();
    expect(await balance()).toBe(1_000);
  });

  // ------------------------------------------------------------ compliance

  it('[BE-SMS-230] {SmsComplianceService.optOut} {SmsComplianceService.removeOptOut} {SmsComplianceService.listOptOuts} {SmsComplianceService.isOptedOut} the opt-out list takes any Bangladeshi spelling, ignores repeats and pages newest first', async () => {
    const consumerId = tenant.consumer.id;
    expect(await compliance.optOut(consumerId, NUMBER)).toEqual({
      phone: NORMALIZED,
      added: true,
    });
    expect(
      await compliance.optOut(consumerId, '+8801712345678', 'STOP'),
    ).toEqual({
      phone: NORMALIZED,
      added: false,
    });
    await compliance.optOut(consumerId, '01812345678');
    await compliance.optOut(consumerId, '01912345678');
    expect(await compliance.isOptedOut(consumerId, NORMALIZED)).toBe(true);
    expect(await compliance.isOptedOut(consumerId + 1, NORMALIZED)).toBe(false);
    const page = await compliance.listOptOuts(consumerId, { take: 2 });
    expect(page.entries.map((e) => e.phone)).toEqual([
      '8801912345678',
      '8801812345678',
    ]);
    expect(page.nextBefore).not.toBeNull();
    const rest = await compliance.listOptOuts(consumerId, {
      before: page.nextBefore ?? undefined,
      take: 999,
    });
    expect(rest.entries).toHaveLength(1);
    expect(rest.nextBefore).toBeNull();
    expect((await compliance.listOptOuts(consumerId)).entries).toHaveLength(3);
    await compliance.removeOptOut(consumerId, NUMBER);
    expect(await compliance.isOptedOut(consumerId, NORMALIZED)).toBe(false);
    await expect(compliance.removeOptOut(consumerId, NUMBER)).rejects.toThrow(
      'not on the opt-out list',
    );
    await expect(compliance.optOut(consumerId, '123')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      compliance.removeOptOut(consumerId, '123'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[BE-SMS-231] {SmsComplianceService.settings} {SmsComplianceService.updateSettings} the weekly promotional limit defaults to 2, is the shop’s to change from 1 to 100 and can return to the default', async () => {
    const consumerId = tenant.consumer.id;
    expect(await compliance.settings(consumerId)).toEqual({
      promoCapPerWeek: 2,
      customCap: null,
      optOutFooter: false,
    });
    expect(
      await compliance.updateSettings(consumerId, { promoCapPerWeek: 5 }),
    ).toMatchObject({ promoCapPerWeek: 5, customCap: 5 });
    expect(
      await compliance.updateSettings(consumerId, { optOutFooter: true }),
    ).toMatchObject({ promoCapPerWeek: 5, optOutFooter: true });
    expect(
      await compliance.updateSettings(consumerId, { promoCapPerWeek: null }),
    ).toMatchObject({ promoCapPerWeek: 2, customCap: null });
    for (const bad of [0, 101, 1.5]) {
      await expect(
        compliance.updateSettings(consumerId, { promoCapPerWeek: bad }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('[BE-SMS-232] {SmsComplianceService.promoCount} {SmsService.send} a customer gets 2 promotional messages a week; the third is CAPPED with nothing reserved; transactional messages and other customers are unaffected; refused messages do not use the allowance', async () => {
    queueOff();
    await topUp(10_000);
    const consumerId = tenant.consumer.id;
    const promo = () => send({ type: 'P', body: 'অফার চলছে' });
    expect((await promo()).status).toBe('accepted');
    expect((await promo()).status).toBe('accepted');
    const third = await promo();
    expect(third).toMatchObject({ status: 'capped', messageStatus: 'CAPPED' });
    const row = await message(idOf(third));
    expect(row).toMatchObject({ status: 'CAPPED', reserved_poisha: 0 });
    expect(row.error).toContain('2 promotional messages a week');
    expect(await compliance.promoCount(prisma, consumerId, NORMALIZED)).toBe(2);
    expect(
      (await send({ to: '01812345678', type: 'P', body: 'অফার' })).status,
    ).toBe('accepted');
    expect((await send({})).status).toBe('accepted');
    // The shop raises its own limit
    await compliance.updateSettings(consumerId, { promoCapPerWeek: 3 });
    expect((await promo()).status).toBe('accepted');
    expect((await promo()).status).toBe('capped');
    // A message older than a week no longer counts
    await db.smsMessage.updateMany({
      where: { transaction_type: 'P', to_number: NORMALIZED },
      data: { created_at: new Date(Date.now() - 8 * 24 * 3600_000) },
    });
    expect(await compliance.promoCount(prisma, consumerId, NORMALIZED)).toBe(0);
    expect((await promo()).status).toBe('accepted');
  });

  it('[BE-SMS-233] {SmsService.send} a customer on the shop’s opt-out list gets no promotional message but still gets transactional ones; the held message costs nothing and is logged', async () => {
    queueOff();
    await topUp(10_000);
    await compliance.optOut(tenant.consumer.id, NUMBER);
    const before = await balance();
    const promo = await send({ type: 'P', body: 'অফার চলছে' });
    expect(promo).toMatchObject({ status: 'opted_out' });
    expect((await message(idOf(promo))).status).toBe('OPTED_OUT');
    expect(await balance()).toBe(before);
    expect((await send({})).status).toBe('accepted');
    expect(provider.sent).toHaveLength(1);
  });

  it('[BE-SMS-234] {SmsComplianceService.addKeyword} {SmsComplianceService.listKeywords} {SmsComplianceService.setKeywordActive} {SmsComplianceService.findBanned} banned content is kept in a list the super-admin edits; matching is on whole words for English and on the text for Bangla', async () => {
    const admin = await adminId();
    const casino = await compliance.addKeyword(' Casino ', 'gambling', admin);
    await compliance.addKeyword('জুয়া', '  ', admin);
    expect(casino.keyword).toBe('casino');
    expect((await compliance.listKeywords()).map((k) => k.category)).toEqual([
      'gambling',
      'other',
    ]);
    expect(await compliance.findBanned('Play CASINO now')).toMatchObject({
      keyword: 'casino',
    });
    expect(await compliance.findBanned('casinos are not matched')).toBeNull();
    expect(await compliance.findBanned('এটি জুয়াড়ি')).toMatchObject({
      keyword: 'জুয়া',
    });
    await compliance.setKeywordActive(casino.id, false, admin);
    expect(await compliance.findBanned('Play casino now')).toBeNull();
    await compliance.setKeywordActive(casino.id, true, admin);
    await expect(
      compliance.addKeyword('CASINO', 'x', admin),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(compliance.addKeyword('  ', 'x', admin)).rejects.toThrow(
      'cannot be empty',
    );
    await expect(
      compliance.setKeywordActive(99_999, true, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('[BE-SMS-235] {SmsService.reviewHeld} {SmsLogService.flagged} promotional text with banned content is held (FLAGGED, no credit reserved) and the super-admin approves it (sent, charged) or rejects it (no charge); transactional text is never held', async () => {
    queueOff();
    await topUp(10_000);
    const admin = await adminId();
    await compliance.addKeyword('casino', 'gambling', admin);
    const held = await send({ type: 'P', body: 'Join our casino', to: NUMBER });
    expect(held).toMatchObject({ status: 'flagged' });
    const row = await message(idOf(held));
    expect(row).toMatchObject({
      status: 'FLAGGED',
      flag_category: 'gambling',
      flag_reason: 'casino',
      reserved_poisha: 0,
    });
    expect(await balance()).toBe(10_000);
    const listed = await log.flagged();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      flagCategory: 'gambling',
      flagKeyword: 'casino',
    });
    // Transactional text is not held
    expect((await send({ body: 'casino invoice' })).status).toBe('accepted');

    const approved = await sms.reviewHeld(idOf(held), { approve: true }, admin);
    expect(approved.status).toBe('SENT');
    expect(await message(idOf(held))).toMatchObject({
      reviewed_by_admin_id: admin,
    });
    await expect(
      sms.reviewHeld(idOf(held), { approve: true }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      sms.reviewHeld(idOf(held), { approve: false }, admin),
    ).rejects.toBeInstanceOf(ConflictException);

    const second = await send({
      type: 'P',
      body: 'casino again',
      to: '01812345678',
    });
    const rejected = await sms.reviewHeld(
      idOf(second),
      { approve: false, reason: 'no' },
      admin,
    );
    expect(rejected.status).toBe('REJECTED');
    expect((await message(idOf(second))).error).toContain(
      'Rejected by review: no',
    );
    await expect(
      sms.reviewHeld('not-a-number', { approve: true }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      sms.reviewHeld('999999', { approve: true }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('[BE-SMS-236] {SmsService.reviewHeld} approval of a held message re-checks the opt-out list and the balance', async () => {
    queueOff();
    const admin = await adminId();
    await compliance.addKeyword('casino', 'gambling', admin);
    const a = await send({ type: 'P', body: 'casino', to: NUMBER });
    const b = await send({ type: 'P', body: 'casino', to: '01812345678' });
    await compliance.optOut(tenant.consumer.id, NUMBER);
    expect(
      (await sms.reviewHeld(idOf(a), { approve: true }, admin)).status,
    ).toBe('OPTED_OUT');
    expect(
      (await sms.reviewHeld(idOf(b), { approve: true }, admin)).status,
    ).toBe('NO_BALANCE');
    expect(await balance()).toBe(0);
  });

  it('[BE-SMS-237] {SmsControlsService.window} {SmsControlsService.setWindow} {SmsService.processMessage} the platform sending window is off by default; when on, a promotional job outside it is held back with a delay, transactional jobs are not', async () => {
    const admin = await adminId();
    expect(await controls.window()).toEqual({
      enabled: false,
      startMinute: 540,
      endMinute: 1200,
    });
    await expect(
      controls.setWindow({ startMinute: 800, endMinute: 700 }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controls.setWindow({ startMinute: -1 }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    // A window that is closed all day except one minute at 00:00 Dhaka
    expect(
      await controls.setWindow(
        { enabled: true, startMinute: 0, endMinute: 1 },
        admin,
      ),
    ).toEqual({ enabled: true, startMinute: 0, endMinute: 1 });
    expect(await controls.window()).toMatchObject({ enabled: true });
    await topUp(10_000);
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    const enqueue = jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    const promo = await send({ type: 'P', body: 'অফার' });
    expect(enqueue.mock.calls[0][3]).toMatchObject({
      delayMs: expect.any(Number),
    });
    const outcome = await sms.processMessage(idOf(promo));
    expect(outcome).toMatchObject({ result: 'paused' });
    expect((outcome as { delayMs: number }).delayMs).toBeGreaterThan(0);
    expect((await message(idOf(promo))).status).toBe('QUEUED');
    const trans = await send({});
    expect(await sms.processMessage(idOf(trans))).toMatchObject({
      result: 'sent',
    });
    await controls.setWindow({ enabled: false }, admin);
    expect(await sms.processMessage(idOf(promo))).toMatchObject({
      result: 'sent',
    });
  });

  it('[BE-SMS-238] {SmsService.processMessage} the provider call limit holds a job for the next second without using an attempt', async () => {
    const limiter = context.moduleRef.get(
      (await import('../../src/sms/sms-rate-limiter')).SmsRateLimiter,
      { strict: false },
    );
    await topUp(10_000);
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    const outcome = await send({});
    jest.spyOn(limiter, 'acquire').mockResolvedValueOnce(700);
    expect(await sms.processMessage(idOf(outcome))).toEqual({
      result: 'paused',
      delayMs: 700,
    });
    expect((await message(idOf(outcome))).attempts).toBe(0);
    expect(await sms.processMessage(idOf(outcome))).toMatchObject({
      result: 'sent',
    });
  });

  // ------------------------------------------------------- delivery reports

  const sentMessage = async (over: Parameters<typeof send>[0] = {}) => {
    queueOff();
    const outcome = await send(over);
    return idOf(outcome);
  };
  const later = (minutes: number) => new Date(Date.now() + minutes * MIN);

  it('[BE-SMS-240] {SmsDeliveryService.run} (happy-path) five minutes after sending the report is fetched and the message is marked delivered; the charge is unchanged and the row is not polled again', async () => {
    await topUp(10_000);
    const id = await sentMessage();
    const sent = await message(id);
    expect(sent.status).toBe('SENT');
    expect(sent.dlr_next_at).not.toBeNull();
    expect(await delivery.run(later(1))).toMatchObject({ polled: 0 });
    const result = await delivery.run(later(6));
    expect(result).toMatchObject({ polled: 1, delivered: 1, deferred: 0 });
    const done = await message(id);
    expect(done).toMatchObject({
      status: 'SENT',
      delivery_status: 'DELIVERED',
      dlr_next_at: null,
      charged_poisha: sent.charged_poisha,
    });
    expect(done.delivered_at).not.toBeNull();
    expect(await delivery.run(later(600))).toMatchObject({ polled: 0 });
    expect(provider.deliveryCalls).toHaveLength(1);
  });

  it('[BE-SMS-241] {SmsDeliveryService.run} accepted but undelivered stays charged (D-084); a report still pending is asked again with growing gaps and ends as "no report" after 48 hours, still charged', async () => {
    await topUp(10_000);
    const undelivered = await sentMessage({ to: '01812345678' });
    provider.defaultDelivery = { state: 'UNDELIVERED', detail: 'Handset off' };
    const charged = (await message(undelivered)).charged_poisha;
    expect(await delivery.run(later(6))).toMatchObject({ undelivered: 1 });
    expect(await message(undelivered)).toMatchObject({
      delivery_status: 'UNDELIVERED',
      delivery_detail: 'Handset off',
      charged_poisha: charged,
      delivered_at: null,
    });
    const before = await balance();

    provider.reset();
    provider.pendingPolls = 2;
    const pending = await sentMessage();
    expect(await delivery.run(later(6))).toMatchObject({
      polled: 1,
      delivered: 0,
    });
    const first = await message(pending);
    expect(first.dlr_attempts).toBe(1);
    expect(first.delivery_status).toBeNull();
    expect(await delivery.run(later(6 + 4))).toMatchObject({ polled: 0 });
    expect(await delivery.run(later(6 + 11))).toMatchObject({ polled: 1 });
    expect((await message(pending)).dlr_attempts).toBe(2);
    // Past the 48 hour window a message nobody reported on is closed with "no report", still charged
    provider.pendingPolls = 99;
    await db.smsMessage.update({
      where: { id: BigInt(pending) },
      data: { dlr_next_at: new Date(Date.now() - 1000) },
    });
    expect(await delivery.run(later(49 * 60))).toMatchObject({ polled: 1 });
    expect(await message(pending)).toMatchObject({
      status: 'SENT',
      delivery_status: 'UNKNOWN',
      dlr_next_at: null,
    });
    expect(await balance()).toBe(
      before - (await message(pending)).charged_poisha,
    );
  });

  /** A message a worker claimed (SENDING) and then died on: reserved, no answer from the provider */
  const crashed = async (to = NUMBER) => {
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    const id = idOf(await send({ to }));
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { status: 'SENDING', updated_at: new Date(Date.now() - 20 * MIN) },
    });
    return id;
  };

  it('[BE-SMS-242] {SmsDeliveryService.sweepStuck} {SmsDeliveryService.run} a message left in SENDING by a dead worker becomes UNKNOWN with its credit kept and is never resent; a recent SENDING message is left alone', async () => {
    await topUp(10_000);
    const id = await crashed();
    const fresh = await crashed('01812345678');
    await db.smsMessage.update({
      where: { id: BigInt(fresh) },
      data: { updated_at: new Date() },
    });
    expect(await delivery.sweepStuck(new Date())).toBe(1);
    const swept = await message(id);
    expect(swept.status).toBe('UNKNOWN');
    expect(swept.reserved_poisha).toBeGreaterThan(0);
    expect(swept.dlr_next_at).not.toBeNull();
    expect((await message(fresh)).status).toBe('SENDING');
    expect(provider.sent).toHaveLength(0);
    expect((await credit.balance(tenant.consumer.id)).reservedPoisha).toBe(
      swept.reserved_poisha + (await message(fresh)).reserved_poisha,
    );
  });

  it('[BE-SMS-243] {SmsDeliveryService.run} an UNKNOWN message that MiMSMS reports on was accepted: it becomes SENT and is charged once at the estimated segments; asking again changes nothing', async () => {
    await topUp(10_000);
    const id = await crashed();
    expect((await delivery.run(later(0))).swept).toBe(1);
    const unknown = await message(id);
    // The tracking id arrived with a response that was then lost on the way back
    await db.smsMessage.update({
      where: { id: unknown.id },
      data: { tracking_id: 'TRK-1', dlr_next_at: new Date(Date.now() - 1000) },
    });
    provider.defaultDelivery = { state: 'UNDELIVERED', detail: 'Handset off' };
    const result = await delivery.run(later(0));
    expect(result).toMatchObject({ polled: 1, confirmed: 1 });
    const done = await message(id);
    expect(done).toMatchObject({
      status: 'SENT',
      delivery_status: 'UNDELIVERED',
      reserved_poisha: 0,
      sms_count: unknown.segments_estimated,
      charged_poisha: unknown.segments_estimated * unknown.unit_price_poisha,
    });
    expect(await balance()).toBe(10_000 - done.charged_poisha);
    expect((await credit.balance(tenant.consumer.id)).reservedPoisha).toBe(0);
    expect(await delivery.run(later(600))).toMatchObject({ polled: 0 });
  });

  it('[BE-SMS-244] {SmsDeliveryService.run} an UNKNOWN message with no tracking id is released after a day and ends FAILED, not charged; it is released only once', async () => {
    await topUp(10_000);
    const id = await crashed();
    await delivery.run(later(0));
    expect((await message(id)).status).toBe('UNKNOWN');
    expect(await delivery.run(later(60))).toMatchObject({ released: 0 });
    const result = await delivery.run(later(25 * 60));
    expect(result).toMatchObject({ released: 1, polled: 1 });
    expect(await message(id)).toMatchObject({
      status: 'FAILED',
      reserved_poisha: 0,
      charged_poisha: 0,
    });
    expect(await balance()).toBe(10_000);
    expect(await delivery.run(later(26 * 60))).toMatchObject({ released: 0 });
    expect(await balance()).toBe(10_000);
    const kinds = (
      await db.creditLedger.findMany({ orderBy: { id: 'asc' } })
    ).map((row) => row.kind);
    expect(kinds.filter((kind) => kind === 'RELEASE')).toHaveLength(1);
  });

  it('[BE-SMS-245] {SmsDeliveryService.run} an UNKNOWN message that stays unreported for 48 hours is released (FAILED); a provider error or the rate limit only reschedules; a SENT message with no tracking id stops being polled', async () => {
    await topUp(10_000);
    const limiter = context.moduleRef.get(
      (await import('../../src/sms/sms-rate-limiter')).SmsRateLimiter,
      { strict: false },
    );
    const id = await crashed();
    await delivery.run(later(0));
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { tracking_id: 'TRK-9', dlr_next_at: new Date(Date.now() - 1000) },
    });
    provider.failNext = new SmsSendError('boom', 'unknown');
    expect(await delivery.run(later(0))).toMatchObject({
      deferred: 1,
      polled: 0,
    });
    expect((await message(id)).dlr_attempts).toBe(1);
    jest.spyOn(limiter, 'acquire').mockResolvedValueOnce(500);
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { dlr_next_at: new Date(Date.now() - 1000) },
    });
    expect(await delivery.run(later(0))).toMatchObject({ deferred: 1 });
    expect(provider.deliveryCalls).toHaveLength(1);
    provider.defaultDelivery = { state: 'UNKNOWN', detail: 'No record' };
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { dlr_next_at: new Date(Date.now() - 1000) },
    });
    expect(await delivery.run(later(0))).toMatchObject({
      polled: 1,
      released: 0,
    });
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { dlr_next_at: new Date(Date.now() - 1000) },
    });
    expect(await delivery.run(later(49 * 60))).toMatchObject({ released: 1 });
    expect(await message(id)).toMatchObject({ status: 'FAILED' });
    expect(await balance()).toBe(10_000);

    // A SENT message the provider gave no tracking id for cannot be polled
    const sentId = await sentMessage({ to: '01812345678' });
    await db.smsMessage.update({
      where: { id: BigInt(sentId) },
      data: { tracking_id: null },
    });
    expect(await delivery.run(later(6))).toMatchObject({ polled: 0 });
    expect((await message(sentId)).dlr_next_at).toBeNull();
  });

  it('[BE-SMS-246] {SmsDeliveryService.run} a message with a final report already on it is skipped, and nothing is polled without a provider', async () => {
    await topUp(10_000);
    const id = await sentMessage();
    await db.smsMessage.update({
      where: { id: BigInt(id) },
      data: { delivery_status: 'DELIVERED' },
    });
    expect(await delivery.run(later(6))).toMatchObject({ polled: 0 });
    const none = new SmsDeliveryService(
      null,
      prisma,
      credit,
      context.moduleRef.get(
        (await import('../../src/sms/sms-rate-limiter')).SmsRateLimiter,
        { strict: false },
      ),
    );
    const unknownId = await crashed('01812345678');
    await none.run(later(0));
    await db.smsMessage.update({
      where: { id: BigInt(unknownId) },
      data: { dlr_next_at: new Date(Date.now() - 1000) },
    });
    expect(await none.run(later(0))).toMatchObject({ released: 0, polled: 0 });
    expect((await message(unknownId)).status).toBe('UNKNOWN');
  });

  // --------------------------------------------------------- log and stats

  it('[BE-SMS-250] {SmsLogService.list} {SmsLogService.get} the shop’s message log filters by number, status, delivery, type, purpose and dates, pages by keyset, and never shows another shop’s messages', async () => {
    queueOff();
    await topUp(10_000);
    const other = await createTenant(db);
    await topUp(10_000, other.consumer.id);
    await send({ purpose: 'invoice' });
    await send({
      to: '01812345678',
      type: 'P',
      body: 'অফার',
      purpose: 'campaign',
    });
    await send({ to: '01912345678', body: 'Third' });
    await sms.send({
      consumerId: other.consumer.id,
      to: NUMBER,
      body: 'Other shop',
      type: 'T',
      idempotencyKey: key(),
    });
    await delivery.run(later(6));
    const consumerId = tenant.consumer.id;
    const all = await log.list(consumerId);
    expect(all.messages).toHaveLength(3);
    expect(all.messages.every((m) => m.consumerId === consumerId)).toBe(true);
    expect(all.messages[0]).toMatchObject({
      to: '8801912345678',
      label: 'Delivered',
      status: 'SENT',
    });
    expect((await log.list(consumerId, { to: NUMBER })).messages).toHaveLength(
      1,
    );
    expect(
      (await log.list(consumerId, { to: '+880 1812' })).messages,
    ).toHaveLength(1);
    expect((await log.list(consumerId, { to: '9123' })).messages).toHaveLength(
      1,
    );
    expect((await log.list(consumerId, { type: 'P' })).messages).toHaveLength(
      1,
    );
    expect(
      (await log.list(consumerId, { purpose: 'invoice' })).messages,
    ).toHaveLength(1);
    expect(
      (await log.list(consumerId, { status: 'FAILED' })).messages,
    ).toHaveLength(0);
    expect(
      (await log.list(consumerId, { delivery: 'DELIVERED' })).messages,
    ).toHaveLength(3);
    expect(
      (
        await log.list(consumerId, {
          from: new Date(Date.now() - 3600_000),
          until: new Date(Date.now() + 3600_000),
        })
      ).messages,
    ).toHaveLength(3);
    expect(
      (await log.list(consumerId, { from: new Date(Date.now() + 3600_000) }))
        .messages,
    ).toHaveLength(0);
    await expect(log.list(consumerId, { to: '12' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect((await log.list(consumerId, { to: '  ' })).messages).toHaveLength(3);
    const page = await log.list(consumerId, { take: 2 });
    expect(page.messages).toHaveLength(2);
    const next = await log.list(consumerId, {
      take: 2,
      before: BigInt(page.nextBefore ?? 0),
    });
    expect(next.messages).toHaveLength(1);
    expect(next.nextBefore).toBeNull();
    // The platform view (consumerId null) sees every shop
    expect((await log.list(null)).messages).toHaveLength(4);
    const mine = all.messages[0].id;
    expect((await log.get(consumerId, mine)).id).toBe(mine);
    await expect(log.get(other.consumer.id, mine)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(log.get(null, 'abc')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((await log.get(null, mine)).id).toBe(mine);
  });

  it('[BE-SMS-251] {SmsLogService.list} what the shop reads for each state of a message', async () => {
    const { statusLabel } = await import('../../src/sms/sms-log.service');
    expect(statusLabel('QUEUED', null)).toBe('Queued');
    expect(statusLabel('SENDING', null)).toBe('Queued');
    expect(statusLabel('SENT', null)).toBe('Sent');
    expect(statusLabel('SENT', 'DELIVERED')).toBe('Delivered');
    expect(statusLabel('SENT', 'UNDELIVERED')).toBe(
      'Sent, not delivered (charged)',
    );
    expect(statusLabel('SENT', 'UNKNOWN')).toBe(
      'Sent, no delivery report (charged)',
    );
    expect(statusLabel('UNKNOWN', null)).toBe('Checking with the operator');
    expect(statusLabel('REJECTED', null)).toBe('Rejected (refunded)');
    expect(statusLabel('FAILED', null)).toBe('Failed (not charged)');
    expect(statusLabel('NO_BALANCE', null)).toBe('Not sent: no balance');
    expect(statusLabel('BLOCKED', null)).toBe('Not sent: paused');
    expect(statusLabel('OPTED_OUT', null)).toBe('Not sent: customer opted out');
    expect(statusLabel('CAPPED', null)).toBe('Not sent: weekly limit reached');
    expect(statusLabel('FLAGGED', null)).toBe('Held for review');
  });

  it('[BE-SMS-252] {SmsLogService.rollup} {SmsLogService.stats} the daily roll-up counts messages by Dhaka day and route, is safe to run again, and follows later delivery reports', async () => {
    queueOff();
    await topUp(10_000);
    await sentMessage();
    await sentMessage({ to: '01812345678', type: 'P', body: 'অফার' });
    await send({ to: '01912345678', body: 'x', senderId: 'NOTMINE' });
    const noBalance = await send({
      consumerId: (await createTenant(db)).consumer.id,
    });
    expect(noBalance.status).toBe('no_balance');
    expect(await log.rollup()).toBe(3);
    expect(await log.rollup()).toBe(3);
    const today = new Date(Date.now() + 6 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const stats = await log.stats(tenant.consumer.id, today, today);
    expect(stats).toHaveLength(2);
    expect(
      stats.find((row) => row.route === 'NONMASKED_TRANSACTIONAL'),
    ).toMatchObject({
      day: today,
      messages: 1,
      sent: 1,
      delivered: 0,
      noBalance: 0,
    });
    await delivery.run(later(6));
    await log.rollup();
    expect(
      (await log.stats(tenant.consumer.id, today, today)).reduce(
        (sum, row) => sum + row.delivered,
        0,
      ),
    ).toBe(2);
    expect(await log.stats(null, today, today)).toHaveLength(3);
    expect(
      await log.stats(tenant.consumer.id, '2020-01-01', '2020-01-02'),
    ).toEqual([]);
    await expect(log.stats(null, 'x', today)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(log.stats(null, today, '2020-01-01')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('[BE-SMS-253] {SmsLogService.purgeOld} finished messages older than the retention period are deleted in batches; unfinished ones and recent ones stay; the roll-up stays', async () => {
    queueOff();
    await topUp(10_000);
    const old = await sentMessage();
    const recent = await sentMessage({ to: '01812345678' });
    jest.spyOn(queue, 'isEnabled').mockReturnValue(true);
    jest
      .spyOn(queue, 'enqueue')
      .mockResolvedValue({ jobId: 'j', duplicate: false });
    const queued = idOf(await send({ to: '01912345678' }));
    const ancient = new Date(Date.now() - 400 * 24 * 3600_000);
    await db.smsMessage.updateMany({
      where: { id: { in: [BigInt(old), BigInt(queued)] } },
      data: { created_at: ancient },
    });
    await log.rollup(new Date(), 1);
    expect(await log.purgeOld(config.smsLogRetentionMonths)).toBe(1);
    expect(
      await db.smsMessage.findUnique({ where: { id: BigInt(old) } }),
    ).toBeNull();
    expect((await message(recent)).status).toBe('SENT');
    expect((await message(queued)).status).toBe('QUEUED');
    expect(await db.messageDailyStat.count()).toBeGreaterThan(0);
    expect(await log.purgeOld(config.smsLogRetentionMonths)).toBe(0);
  });

  // --------------------------------------------------------------- monitor

  it('[BE-SMS-260] {SmsMonitorService.check} {SmsMonitorService.latest} what shops hold is compared with the master balance; an alert is raised once per appearance and the snapshot is kept', async () => {
    await topUp(5_000);
    expect(await monitor.latest()).toBeNull();
    provider.balancePoisha = 100_000;
    const healthy = await monitor.check();
    expect(healthy.newAlerts).toEqual([]);
    expect(healthy.snapshot).toMatchObject({
      master_balance_poisha: 100_000,
      shops_total_poisha: 5_000,
      alerts: [],
    });
    provider.balancePoisha = 1_000;
    const first = await monitor.check();
    expect(first.newAlerts).toEqual(['shop_balances_exceed_master']);
    const second = await monitor.check();
    expect(second.newAlerts).toEqual([]);
    expect(second.snapshot.alerts).toEqual(['shop_balances_exceed_master']);
    expect((await monitor.latest())?.id).toBe(second.snapshot.id);
    provider.balancePoisha = 100_000;
    expect((await monitor.check()).snapshot.alerts).toEqual([]);
  });

  it('[BE-SMS-261] {SmsMonitorService.check} an expiring or expired master balance, an unreachable provider and old snapshots are handled', async () => {
    const now = new Date();
    provider.balanceExpiresAt = new Date(now.getTime() + 3 * 24 * 3600_000);
    expect((await monitor.check(now)).snapshot.alerts).toEqual([
      'master_balance_expiring',
    ]);
    provider.balanceExpiresAt = new Date(now.getTime() - 1000);
    expect((await monitor.check(now)).snapshot.alerts).toEqual([
      'master_balance_expired',
    ]);
    provider.balanceExpiresAt = new Date(now.getTime() + 30 * 24 * 3600_000);
    expect((await monitor.check(now)).snapshot.alerts).toEqual([]);
    provider.failNext = new SmsSendError('down', 'unknown');
    const down = await monitor.check(now);
    expect(down.snapshot).toMatchObject({
      master_balance_poisha: null,
      alerts: ['master_balance_unavailable'],
    });
    await db.smsMasterSnapshot.updateMany({
      data: { checked_at: new Date(now.getTime() - 40 * 24 * 3600_000) },
    });
    await monitor.check(now);
    expect(await db.smsMasterSnapshot.count()).toBe(1);
    // Without a provider only what shops hold is counted
    const none = new SmsMonitorService(null, prisma, credit);
    expect((await none.check(now)).snapshot).toMatchObject({
      master_balance_poisha: null,
      alerts: [],
    });
  });

  it('[BE-SMS-262] {SmsMonitorService.verifyLedger} an empty list is healthy; a balance that disagrees with its ledger is reported', async () => {
    await topUp(5_000);
    expect(await monitor.verifyLedger()).toEqual({ mismatches: [] });
    await db.creditBalance.updateMany({
      where: { consumer_id: tenant.consumer.id },
      data: { balance_poisha: 1 },
    });
    expect((await monitor.verifyLedger()).mismatches).toHaveLength(1);
    await db.creditBalance.updateMany({
      where: { consumer_id: tenant.consumer.id },
      data: { balance_poisha: 5_000 },
    });
  });

  // ------------------------------------------------------------------ HTTP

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

  it('[BE-SMS-270] admin routes for senders, masking, flagged review, keywords, controls, monitor and stats need the `messaging` permission and work end to end', async () => {
    const http = api(context.app);
    const allowed = await createAdmin(db);
    const without = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    for (const path of [
      '/admin/messaging/sender-ids',
      '/admin/messaging/masking-requests',
      '/admin/messaging/fees',
      '/admin/messaging/flagged',
      '/admin/messaging/keywords',
      '/admin/messaging/controls/window',
      '/admin/messaging/master-monitor',
      '/admin/messaging/messages',
    ]) {
      expect((await http.asAdmin(allowed).get(path)).status).toBe(200);
      expect((await http.asAdmin(without).get(path)).status).toBe(403);
      expect((await http.anonymous().get(path)).status).toBe(401);
      expect((await http.as(tenant.adminUser).get(path)).status).toBe(401);
    }
    const as = http.asAdmin(allowed);
    const created = await as.post('/admin/messaging/sender-ids', {
      sender: 'ROUTEBR',
      masked: true,
    });
    expect(created.status).toBe(201);
    expect(
      (await as.post('/admin/messaging/sender-ids', { masked: true })).status,
    ).toBe(400);
    expect(
      (
        await as.post(
          `/admin/messaging/shops/${tenant.consumer.id}/sender-ids`,
          {
            sender_id: created.body.id,
            default_promotional: true,
          },
        )
      ).body,
    ).toEqual([expect.objectContaining({ sender: 'ROUTEBR', assigned: true })]);
    expect(
      (await as.get(`/admin/messaging/shops/${tenant.consumer.id}/sender-ids`))
        .body,
    ).toHaveLength(1);
    expect(
      (
        await as.patch(`/admin/messaging/sender-ids/${created.body.id}`, {
          active: false,
        })
      ).body.active,
    ).toBe(false);
    expect(
      (
        await as.delete(
          `/admin/messaging/shops/${tenant.consumer.id}/sender-ids/${created.body.id}`,
        )
      ).body,
    ).toEqual([]);
    expect(
      (
        await as.put('/admin/messaging/fees/MASKING_SETUP', {
          amount_poisha: 0,
        })
      ).body,
    ).toEqual([{ code: 'MASKING_SETUP', amountPoisha: 0 }]);

    const request = await masking.submit(tenant.consumer.id, null, {
      brandName: 'HTTPBRAND',
      documents: allDocs(),
    });
    expect(
      (await as.get(`/admin/messaging/masking-requests/${request.id}`)).body
        .status,
    ).toBe('SUBMITTED');
    expect(
      (await as.get('/admin/messaging/masking-requests?status=SUBMITTED')).body,
    ).toHaveLength(1);
    expect(
      (
        await as.post(
          `/admin/messaging/masking-requests/${request.id}/forward`,
          {},
        )
      ).body.status,
    ).toBe('FORWARDED');
    expect(
      (
        await as.post(
          `/admin/messaging/masking-requests/${request.id}/reject`,
          { reason: 'no' },
        )
      ).body.status,
    ).toBe('REJECTED');
    const second = await masking.submit(tenant.consumer.id, null, {
      brandName: 'HTTPBRAND',
      documents: allDocs(),
    });
    await as.post(`/admin/messaging/masking-requests/${second.id}/forward`, {});
    expect(
      (
        await as.post(
          `/admin/messaging/masking-requests/${second.id}/approve`,
          { default_transactional: true },
        )
      ).body,
    ).toMatchObject({ status: 'APPROVED', sender: 'HTTPBRAND' });

    const keyword = await as.post('/admin/messaging/keywords', {
      keyword: 'lottery',
      category: 'gambling',
    });
    expect(keyword.status).toBe(201);
    expect(
      (
        await as.patch(`/admin/messaging/keywords/${keyword.body.id}`, {
          active: false,
        })
      ).body.active,
    ).toBe(false);
    queueOff();
    await topUp(10_000);
    await compliance.setKeywordActive(keyword.body.id, true, allowed.id);
    const flagged = await send({ type: 'P', body: 'lottery win' });
    expect((await as.get('/admin/messaging/flagged')).body).toHaveLength(1);
    expect(
      (await as.post(`/admin/messaging/flagged/${idOf(flagged)}/approve`, {}))
        .body.status,
    ).toBe('SENT');
    const again = await send({
      type: 'P',
      body: 'lottery win',
      to: '01812345678',
    });
    expect(
      (
        await as.post(`/admin/messaging/flagged/${idOf(again)}/reject`, {
          reason: 'bad',
        })
      ).body.status,
    ).toBe('REJECTED');

    expect(
      (
        await as.patch('/admin/messaging/controls/window', {
          enabled: true,
          start_minute: 600,
          end_minute: 700,
        })
      ).body,
    ).toEqual({ enabled: true, startMinute: 600, endMinute: 700 });
    expect(
      (
        await as.patch('/admin/messaging/controls/window', {
          start_minute: 800,
        })
      ).status,
    ).toBe(400);
    expect(
      (await as.get('/admin/messaging/controls/window')).body.enabled,
    ).toBe(true);
    expect(
      (await as.post('/admin/messaging/master-monitor/run')).body.snapshot,
    ).toBeDefined();
    expect(
      (await as.get('/admin/messaging/master-monitor')).body.snapshot,
    ).not.toBeNull();
    expect((await as.post('/admin/messaging/ledger/verify')).body).toEqual({
      mismatches: [],
    });
    expect((await as.post('/admin/messaging/delivery/run')).body).toMatchObject(
      { polled: 0 },
    );
    const today = new Date().toISOString().slice(0, 10);
    expect(
      (await as.post('/admin/messaging/stats/rollup')).body.rows,
    ).toBeGreaterThan(0);
    expect(
      (
        await as.get(
          `/admin/messaging/stats?from=${today}&to=${today}&consumerId=${tenant.consumer.id}`,
        )
      ).status,
    ).toBe(200);
    const list = await as.get(
      `/admin/messaging/messages?consumerId=${tenant.consumer.id}&status=SENT&before=99999999&take=5&from=2020-01-01&until=2099-01-01`,
    );
    expect(list.status).toBe(200);
    expect(list.body.messages).toHaveLength(1);
  });

  it('[BE-SMS-271] shop routes for sender IDs, masking requests, opt-outs, compliance settings, messages and stats need the plan feature and the matching messaging permission, and show only the shop’s own data', async () => {
    await enableSms(tenant);
    const view = api(context.app).as(
      await tenant.user(['messaging.view'] as never[]),
    );
    const settings = api(context.app).as(
      await tenant.user(['messaging.settings'] as never[]),
    );
    const base = '/consumer/messaging/sms';
    for (const path of [
      'sender-ids',
      'masking-requests',
      'opt-outs',
      'compliance-settings',
      'messages',
    ]) {
      expect((await view.get(`${base}/${path}`)).status).toBe(200);
    }
    expect(
      (await view.post(`${base}/opt-outs`, { phone: NUMBER })).status,
    ).toBe(403);
    expect(
      (
        await view.patch(`${base}/compliance-settings`, {
          promo_cap_per_week: 3,
        })
      ).status,
    ).toBe(403);
    expect((await view.post(`${base}/masking-requests`, {})).status).toBe(403);

    expect(
      (await settings.post(`${base}/opt-outs`, { phone: NUMBER })).body,
    ).toEqual({
      phone: NORMALIZED,
      added: true,
    });
    expect(
      (await view.get(`${base}/opt-outs?take=10`)).body.entries,
    ).toHaveLength(1);
    expect(
      (
        await settings.patch(`${base}/compliance-settings`, {
          promo_cap_per_week: 4,
          opt_out_footer: true,
        })
      ).body,
    ).toMatchObject({ promoCapPerWeek: 4, optOutFooter: true });
    expect(
      (await view.get(`${base}/compliance-settings`)).body.promoCapPerWeek,
    ).toBe(4);
    expect(
      (
        await settings.patch(`${base}/compliance-settings`, {
          promo_cap_per_week: 500,
        })
      ).status,
    ).toBe(400);
    expect((await settings.delete(`${base}/opt-outs/${NUMBER}`)).body).toEqual({
      removed: true,
    });
    expect((await settings.delete(`${base}/opt-outs/${NUMBER}`)).status).toBe(
      404,
    );

    const submitted = await settings.post(`${base}/masking-requests`, {
      brand_name: 'SHOPBRAND',
      documents: allDocs(),
    });
    expect(submitted.status).toBe(201);
    expect(
      (await view.get(`${base}/masking-requests/${submitted.body.id}`)).body
        .brandName,
    ).toBe('SHOPBRAND');
    const other = await createTenant(db);
    await enableSms(other);
    const theirs = api(context.app).as(
      await other.user(['messaging.view'] as never[]),
    );
    expect(
      (await theirs.get(`${base}/masking-requests/${submitted.body.id}`))
        .status,
    ).toBe(404);
    expect((await theirs.get(`${base}/masking-requests`)).body).toEqual([]);
    expect(
      (
        await settings.post(
          `${base}/masking-requests/${submitted.body.id}/cancel`,
        )
      ).body.status,
    ).toBe('CANCELLED');

    queueOff();
    await topUp(10_000);
    const sent = await send({});
    expect(
      (
        await view.get(
          `${base}/messages?to=${NUMBER}&status=SENT&type=T&take=5`,
        )
      ).body.messages,
    ).toHaveLength(1);
    expect((await view.get(`${base}/messages/${idOf(sent)}`)).body.id).toBe(
      idOf(sent),
    );
    expect((await theirs.get(`${base}/messages/${idOf(sent)}`)).status).toBe(
      404,
    );
    expect((await theirs.get(`${base}/messages`)).body.messages).toEqual([]);
    await log.rollup();
    const today = new Date(Date.now() + 6 * 3600_000)
      .toISOString()
      .slice(0, 10);
    expect(
      (await view.get(`${base}/stats?from=${today}&to=${today}`)).body,
    ).toHaveLength(1);
    expect(
      (
        await view.get(
          `${base}/messages?from=${today}&until=2099-01-01&before=99999999`,
        )
      ).status,
    ).toBe(200);
  });
  it('[BE-SMS-280] {SmsService.send} the shop sends one message: needs messaging.send, route is promotional, retries send once, customer id resolves to the phone, and every refusal is a readable status', async () => {
    await enableSms(tenant);
    await topUp(10_000);
    const base = '/consumer/messaging/sms/send';
    const viewOnly = api(context.app).as(
      await tenant.user(['messaging.view'] as never[]),
    );
    const sender = api(context.app).as(
      await tenant.user(['messaging.send'] as never[]),
    );
    expect(
      (
        await viewOnly.post(base, {
          to: NUMBER,
          body: 'hi',
          idempotency_key: 'abcdefgh1',
        })
      ).status,
    ).toBe(403);
    expect((await api(context.app).anonymous().post(base, {})).status).toBe(
      401,
    );

    const first = await sender.post(base, {
      to: NUMBER,
      body: 'Hello from the shop',
      idempotency_key: 'abcdefgh1',
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'accepted' });
    const row = await message(first.body.message_id);
    expect(row).toMatchObject({
      transaction_type: 'P',
      purpose: 'one_off',
      to_number: NORMALIZED,
    });
    // a double click or retry with the same key sends and charges once
    const again = await sender.post(base, {
      to: NUMBER,
      body: 'Hello from the shop',
      idempotency_key: 'abcdefgh1',
    });
    expect(again.body).toMatchObject({
      status: 'duplicate',
      message_id: first.body.message_id,
    });
    expect(provider.sent).toHaveLength(1);

    // a customer id resolves to the customer's phone; another shop's customer is a 404
    const customer = await db.customer.create({
      data: {
        consumer_id: tenant.consumer.id,
        name: 'Rahim',
        phone: '01812345678',
        customer_type: 'regular',
      },
    });
    const other = await createTenant(db);
    const theirs = await db.customer.create({
      data: {
        consumer_id: other.consumer.id,
        name: 'X',
        phone: '01912345678',
        customer_type: 'regular',
      },
    });
    const viaCustomer = await sender.post(base, {
      customer_id: customer.id,
      body: 'Hi Rahim',
      idempotency_key: 'abcdefgh2',
    });
    expect((await message(viaCustomer.body.message_id)).to_number).toBe(
      '8801812345678',
    );
    expect(
      (
        await sender.post(base, {
          customer_id: theirs.id,
          body: 'x',
          idempotency_key: 'abcdefgh3',
        })
      ).status,
    ).toBe(404);

    // refusals
    expect(
      (await sender.post(base, { body: 'x', idempotency_key: 'abcdefgh4' }))
        .status,
    ).toBe(400);
    const badNumber = await sender.post(base, {
      to: '12345',
      body: 'x',
      idempotency_key: 'abcdefgh5',
    });
    expect(badNumber.status).toBe(400);
    expect(badNumber.body.message).toMatch(/Bangladeshi mobile/);
    expect(
      (
        await sender.post(base, {
          to: NUMBER,
          body: 'x',
          sender_id: 'NOTMINE',
          idempotency_key: 'abcdefgh6',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sender.post(base, {
          to: NUMBER,
          body: 'x',
          idempotency_key: 'short',
        })
      ).status,
    ).toBe(400);

    // stop at zero: the message is in the log as "Not sent: no balance", nothing is charged
    await credit.credit({
      consumerId: tenant.consumer.id,
      amountPoisha: -(await balance()),
      kind: 'ADJUSTMENT',
      note: 'zero it',
      actorAdminId: null,
    });
    const broke = await sender.post(base, {
      to: '01612345678',
      body: 'No money',
      idempotency_key: 'abcdefgh7',
    });
    expect(broke.status).toBe(201);
    expect(broke.body).toMatchObject({
      status: 'no_balance',
      available_poisha: 0,
    });
    expect((await message(broke.body.message_id)).status).toBe('NO_BALANCE');

    // a shop kill switch is a readable 409
    await controls.setShop(tenant.consumer.id, true, 'abuse', await adminId());
    const paused = await sender.post(base, {
      to: '01512345678',
      body: 'x',
      idempotency_key: 'abcdefgh8',
    });
    expect(paused.status).toBe(409);
    expect(paused.body.message).toMatch(/paused for your shop/);
  });
});
