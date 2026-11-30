import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import * as request from 'supertest';
import { InMemorySmsProvider } from '../../src/sms/providers/in-memory-sms.provider';
import { SMS_PROVIDER } from '../../src/sms/sms.types';
import { CampaignSettingsService } from '../../src/campaigns/campaign-settings.service';
import { MessageTemplateService } from '../../src/campaigns/message-template.service';
import { PromoCodeService } from '../../src/campaigns/promo-code.service';
import { SegmentService } from '../../src/campaigns/segment.service';
import { ShortLinkService } from '../../src/campaigns/short-link.service';
import { createPromotion, createTenant } from '../factories';
import { createTestApp } from '../helpers/app';
import { CampaignWorld, campaignWorld } from '../helpers/campaigns';
import { disconnect, getPrisma } from '../helpers/db';

describe('campaigns: templates, audiences, codes, links, settings (real Postgres)', () => {
  const db = getPrisma();
  const sms = new InMemorySmsProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let boot: Parameters<typeof campaignWorld>[1];
  let c: CampaignWorld;
  let templates: MessageTemplateService;
  let segments: SegmentService;
  let codes: PromoCodeService;
  let links: ShortLinkService;
  let settings: CampaignSettingsService;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[SMS_PROVIDER, sms]] });
    const get = <T>(token: new (...args: never[]) => T) =>
      context.moduleRef.get(token, { strict: false });
    boot = { app: context.app, get };
    templates = get(MessageTemplateService);
    segments = get(SegmentService);
    codes = get(PromoCodeService);
    links = get(ShortLinkService);
    settings = get(CampaignSettingsService);
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    sms.reset();
    c = await campaignWorld(db, boot);
  });
  afterEach(() => c.w.check());

  const other = () => createTenant(db);

  // ------------------------------------------------------------- templates

  it('[BE-CAMP-100] {MessageTemplateService.create} {MessageTemplateService.list} (happy-path) a template is saved and listed by name', async () => {
    await templates.create(c.shop, c.manager.id, {
      name: 'Zed',
      body: 'Hi {customer_name}',
    });
    await templates.create(c.shop, c.manager.id, {
      name: 'Alpha',
      body: 'Eid offer at {shop_name}',
    });
    const list = await templates.list(c.shop);
    expect(list.map((t) => t.name)).toEqual(['Alpha', 'Zed']);
  });

  it('[BE-CAMP-101] {MessageTemplateService.create} {MessageTemplateService.update} (failure) unknown variables and duplicate names are refused', async () => {
    await templates.create(c.shop, null, { name: 'One', body: 'ok' });
    await expect(
      templates.create(c.shop, null, { name: 'Two', body: 'Hello {nope}' }),
    ).rejects.toThrow('{nope} is not a known variable.');
    await expect(
      templates.create(c.shop, null, { name: 'One', body: 'again' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const two = await templates.create(c.shop, null, {
      name: 'Two',
      body: 'ok',
    });
    await expect(
      templates.update(c.shop, two.id, { name: 'One' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      templates.update(c.shop, two.id, { body: '{bad}' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[BE-CAMP-102] {MessageTemplateService.update} {MessageTemplateService.remove} {MessageTemplateService.find} (happy-path) a template is edited, found and deleted', async () => {
    const t = await templates.create(c.shop, null, { name: 'T', body: 'one' });
    const edited = await templates.update(c.shop, t.id, { body: ' two ' });
    expect(edited.body).toBe('two');
    expect((await templates.find(c.shop, t.id)).body).toBe('two');
    await templates.remove(c.shop, t.id);
    expect(await templates.list(c.shop)).toEqual([]);
  });

  it('[BE-CAMP-103] {MessageTemplateService.find} {MessageTemplateService.update} {MessageTemplateService.remove} {MessageTemplateService.list} (cross-tenant) (failure) another shop cannot read, edit or delete a template', async () => {
    const theirs = await other();
    const t = await templates.create(theirs.consumer.id, null, {
      name: 'T',
      body: 'secret',
    });
    await expect(templates.find(c.shop, t.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      templates.update(c.shop, t.id, { body: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(templates.remove(c.shop, t.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await templates.list(c.shop)).toEqual([]);
    expect(
      (await db.messageTemplate.findUniqueOrThrow({ where: { id: t.id } }))
        .body,
    ).toBe('secret');
  });

  // ------------------------------------------------------------- audiences

  /** Three customers: a big spender who bought long ago, a recent small buyer, and one who never bought (opted out too) */
  async function seedAudience() {
    const variant = await c.w.stock({
      price: 1000,
      batches: [{ qty: 50, cost: 100 }],
    });
    const big = await c.customer({
      name: 'Big',
      birthday: new Date('1990-12-05'),
      email: 'big@example.test',
    });
    const small = await c.customer({
      name: 'Small',
      customer_type: 'wholesale',
    });
    const never = await c.customer({ name: 'Never' });
    const bigSale = await c.w.sell([{ variant, qty: 5 }], {
      customer_id: big.id,
    });
    await db.sale.update({
      where: { id: bigSale.id },
      data: { sale_date: new Date(Date.now() - 60 * 86_400_000) },
    });
    await c.w.sell([{ variant, qty: 1 }], { customer_id: small.id });
    return { big, small, never, variant };
  }
  const count = (filter: object) =>
    segments.count(c.shop, segments.clean(filter));

  it('[BE-CAMP-110] {SegmentService.count} (happy-path) each rule narrows the audience as it says', async () => {
    const { never } = await seedAudience();
    expect((await count({})).reachable).toBe(3);
    expect((await count({ min_spent: 4000 })).reachable).toBe(1);
    expect((await count({ min_orders: 1 })).reachable).toBe(2);
    expect((await count({ never_purchased: true })).reachable).toBe(1);
    expect((await count({ last_purchase_days_min: 30 })).reachable).toBe(1);
    expect((await count({ last_purchase_days_max: 30 })).reachable).toBe(1);
    expect((await count({ customer_types: ['wholesale'] })).reachable).toBe(1);
    expect((await count({ has_email: true })).reachable).toBe(1);
    expect((await count({ birthday_month: 12 })).reachable).toBe(1);
    expect((await count({ min_avg_basket: 3000 })).reachable).toBe(1);
    expect((await count({ has_due: true })).reachable).toBe(0);
    expect((await count({ ordered_online: true })).reachable).toBe(0);
    expect(
      (await count({ branch_ids: [c.w.tenant.branches[0].id] })).reachable,
    ).toBe(2);
    expect(
      (
        await count({
          min_spent: 4000,
          never_purchased: false,
          last_purchase_days_min: 30,
        })
      ).reachable,
    ).toBe(1);
    await db.smsOptOut.create({
      data: {
        consumer_id: c.shop,
        phone: `88${never.phone}`,
        source: 'MANUAL',
      },
    });
    expect(await count({})).toEqual({ reachable: 2, opted_out: 1 });
  });

  it('[BE-CAMP-111] {SegmentService.count} (happy-path) category, brand and product rules follow what the customer bought', async () => {
    const { variant } = await seedAudience();
    const product = await db.productVariant.findUniqueOrThrow({
      where: { id: variant.id },
      include: { product: true },
    });
    expect((await count({ product_ids: [product.product_id] })).reachable).toBe(
      2,
    );
    expect(
      (await count({ product_ids: [product.product_id + 999] })).reachable,
    ).toBe(0);
    expect((await count({ category_ids: [999999] })).reachable).toBe(0);
    expect((await count({ brand_ids: [999999] })).reachable).toBe(0);
  });

  it('[BE-CAMP-112] {SegmentService.audience} (happy-path) pages walk the audience by customer id and end with no cursor; invalid mobiles and opted-out numbers are left out', async () => {
    await seedAudience();
    await c.customer({ name: 'Bad', phone: '12345' });
    const first = await segments.audience(c.shop, null, 0, 2);
    expect(first.rows).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    const second = await segments.audience(
      c.shop,
      null,
      first.next_cursor as number,
      2,
    );
    expect(second.rows).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    const all = [...first.rows, ...second.rows];
    expect(all.map((r) => r.name)).toEqual(['Big', 'Small', 'Never']);
    expect(all[0].last_purchase).not.toBeNull();
    expect(all[2].last_purchase).toBeNull();
  });

  it('[BE-CAMP-113] {SegmentService.audience} {SegmentService.count} (happy-path) a pasted list is walked by position and matched to customers by phone', async () => {
    const { big } = await seedAudience();
    const filter = segments.clean({
      mode: 'LIST',
      consent: true,
      phones: [big.phone, '01899999999', '01888888888'],
    });
    expect(await segments.count(c.shop, filter)).toEqual({
      reachable: 3,
      opted_out: 0,
    });
    const first = await segments.audience(c.shop, filter, 0, 2);
    expect(first.rows.map((r) => r.phone)).toEqual([
      `88${big.phone}`,
      '8801899999999',
    ]);
    expect(first.rows[0].customer_id).toBe(big.id);
    expect(first.rows[1].customer_id).toBeNull();
    expect(first.next_cursor).toBe(2);
    const last = await segments.audience(c.shop, filter, 2, 2);
    expect(last.rows).toHaveLength(1);
    expect(last.next_cursor).toBeNull();
  });

  it('[BE-CAMP-114] {SegmentService.audience} {SegmentService.count} {SegmentService.person} {SegmentService.matches} (cross-tenant) an audience never includes another shop’s customers', async () => {
    await seedAudience();
    const theirs = await other();
    const stranger = await createCustomerFor(theirs.consumer.id);
    expect(
      (await segments.audience(c.shop, null, 0, 50)).rows.map(
        (r) => r.customer_id,
      ),
    ).not.toContain(stranger.id);
    expect((await segments.count(c.shop, { mode: 'FILTER' })).reachable).toBe(
      3,
    );
    expect(await segments.person(c.shop, stranger.id)).toBeNull();
    expect(
      await segments.matches(c.shop, { mode: 'FILTER' }, stranger.id),
    ).toBe(false);
  });
  const createCustomerFor = (consumerId: number) =>
    db.customer.create({
      data: {
        consumer_id: consumerId,
        name: 'Stranger',
        phone: '01799999999',
        customer_type: 'regular',
      },
    });

  it('[BE-CAMP-115] {SegmentService.person} {SegmentService.matches} (happy-path) one customer’s numbers and audience membership', async () => {
    const { big, small } = await seedAudience();
    const person = await segments.person(c.shop, big.id);
    expect(person).toMatchObject({
      customer_id: big.id,
      name: 'Big',
      points: expect.any(Number),
      due: 0,
    });
    expect(person?.last_purchase).not.toBeNull();
    expect(
      await segments.matches(
        c.shop,
        segments.clean({ min_spent: 4000 }),
        big.id,
      ),
    ).toBe(true);
    expect(
      await segments.matches(
        c.shop,
        segments.clean({ min_spent: 4000 }),
        small.id,
      ),
    ).toBe(false);
    const list = segments.clean({
      mode: 'LIST',
      consent: true,
      phones: [big.phone],
    });
    expect(await segments.matches(c.shop, list, big.id)).toBe(true);
    expect(await segments.matches(c.shop, list, small.id)).toBe(false);
  });

  it('[BE-CAMP-116] {SegmentService.create} {SegmentService.get} {SegmentService.list} {SegmentService.update} {SegmentService.remove} (happy-path) a saved audience is created, read, changed and deleted', async () => {
    const created = await segments.create(c.shop, c.manager.id, {
      name: 'VIP',
      filter: { min_spent: 5000 },
    });
    expect(created.filter).toEqual({ mode: 'FILTER', min_spent: 5000 });
    expect((await segments.get(c.shop, created.id)).name).toBe('VIP');
    expect((await segments.list(c.shop)).map((s) => s.name)).toEqual(['VIP']);
    const changed = await segments.update(c.shop, created.id, {
      name: 'Gold',
      filter: { min_orders: 3 },
    });
    expect(changed).toMatchObject({
      name: 'Gold',
      filter: { mode: 'FILTER', min_orders: 3 },
    });
    await segments.remove(c.shop, created.id);
    expect(await segments.list(c.shop)).toEqual([]);
  });

  it('[BE-CAMP-117] {SegmentService.create} {SegmentService.update} {SegmentService.clean} {SegmentService.remove} {SegmentService.get} (failure) bad rules, duplicate names, audiences in use and unknown ids are refused', async () => {
    await expect(
      segments.create(c.shop, null, { name: 'x', filter: { drop: 1 } }),
    ).rejects.toThrow('"drop" is not a rule you can use.');
    expect(() => segments.clean(null)).toThrow(BadRequestException);
    const a = await segments.create(c.shop, null, { name: 'A', filter: {} });
    await expect(
      segments.create(c.shop, null, { name: 'A', filter: {} }),
    ).rejects.toBeInstanceOf(ConflictException);
    const b = await segments.create(c.shop, null, { name: 'B', filter: {} });
    await expect(
      segments.update(c.shop, b.id, { name: 'A' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await db.campaign.create({
      data: {
        consumer_id: c.shop,
        name: 'Live',
        kind: 'ONE_TIME',
        body: 'x',
        segment_id: a.id,
        status: 'SCHEDULED',
      },
    });
    await expect(segments.remove(c.shop, a.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(segments.get(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('[BE-CAMP-118] {SegmentService.get} {SegmentService.update} {SegmentService.remove} {SegmentService.list} (cross-tenant) (failure) another shop’s audience is invisible', async () => {
    const theirs = await other();
    const s = await segments.create(theirs.consumer.id, null, {
      name: 'Theirs',
      filter: {},
    });
    await expect(segments.get(c.shop, s.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      segments.update(c.shop, s.id, { name: 'Mine' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(segments.remove(c.shop, s.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await segments.list(c.shop)).toEqual([]);
  });

  // ------------------------------------------------------------ promo codes

  async function promotion() {
    return createPromotion(db, c.w.tenant);
  }

  it('[BE-CAMP-120] {PromoCodeService.create} {PromoCodeService.list} {PromoCodeService.find} {PromoCodeService.update} {PromoCodeService.remove} (happy-path) a shared code is made, listed, switched off and deleted', async () => {
    const promo = await promotion();
    const made = await codes.create(c.shop, c.manager.id, {
      code: ' eid20 ',
      promotion_id: promo.id,
      max_redemptions: 5,
    });
    expect(made).toMatchObject({
      code: 'EID20',
      kind: 'SHARED',
      max_redemptions: 5,
      redeemed_count: 0,
    });
    expect((await codes.list(c.shop)).total).toBe(1);
    expect((await codes.list(c.shop, { q: 'eid' })).items[0].id).toBe(made.id);
    expect((await codes.list(c.shop, { q: 'zzz' })).total).toBe(0);
    expect((await codes.find(c.shop, made.id)).promotion.name).toBe(promo.name);
    expect(
      (
        await codes.update(c.shop, made.id, {
          active: false,
          max_redemptions: 9,
        })
      ).active,
    ).toBe(false);
    await codes.remove(c.shop, made.id);
    expect((await codes.list(c.shop)).total).toBe(0);
  });

  it('[BE-CAMP-121] {PromoCodeService.create} {PromoCodeService.update} {PromoCodeService.remove} {PromoCodeService.find} (failure) bad shapes, duplicates, lowered limits and used codes are refused', async () => {
    const promo = await promotion();
    await expect(
      codes.create(c.shop, null, { code: 'a b', promotion_id: promo.id }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      codes.create(c.shop, null, { code: 'OK1', promotion_id: 999999 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      codes.create(c.shop, null, {
        code: 'OK1',
        promotion_id: promo.id,
        max_redemptions: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const one = await codes.create(c.shop, null, {
      code: 'OK1',
      promotion_id: promo.id,
    });
    await expect(
      codes.create(c.shop, null, { code: 'ok1', promotion_id: promo.id }),
    ).rejects.toBeInstanceOf(ConflictException);
    await db.promoCode.update({
      where: { id: one.id },
      data: { redeemed_count: 2 },
    });
    await expect(
      codes.update(c.shop, one.id, { max_redemptions: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(codes.remove(c.shop, one.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const unique = await codes.issueUnique(db, {
      consumerId: c.shop,
      promotionId: promo.id,
      customerId: null,
      phone: '8801711000000',
    });
    await expect(
      codes.update(c.shop, unique.id, { max_redemptions: 3 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(codes.find(c.shop, 999999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('[BE-CAMP-122] {PromoCodeService.create} {PromoCodeService.update} {PromoCodeService.remove} {PromoCodeService.find} {PromoCodeService.list} (cross-tenant) (failure) a code can only point at, and be managed by, its own shop', async () => {
    const theirs = await other();
    const theirPromo = await createPromotion(db, theirs);
    await expect(
      codes.create(c.shop, null, { code: 'MINE', promotion_id: theirPromo.id }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const theirCode = await codes.create(theirs.consumer.id, null, {
      code: 'THEIRS',
      promotion_id: theirPromo.id,
    });
    await expect(codes.find(c.shop, theirCode.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      codes.update(c.shop, theirCode.id, { active: false }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(codes.remove(c.shop, theirCode.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((await codes.list(c.shop)).total).toBe(0);
  });

  it('[BE-CAMP-123] {PromoCodeService.lookup} (happy-path) a good code says which promotion it unlocks, whatever the letter case', async () => {
    const promo = await promotion();
    await codes.create(c.shop, null, { code: 'EID20', promotion_id: promo.id });
    const found = await codes.lookup(c.shop, ' eid20 ');
    expect(found).toMatchObject({
      code: 'EID20',
      kind: 'SHARED',
      promotion: { id: promo.id, discount_value: 10 },
    });
  });

  it('[BE-CAMP-124] {PromoCodeService.lookup} (failure) unknown, switched-off, expired, used-up, other-customer and other-shop codes are refused with a plain reason', async () => {
    const promo = await promotion();
    await expect(codes.lookup(c.shop, 'NOPE')).rejects.toThrow(
      'That code is not valid.',
    );
    const code = await codes.create(c.shop, null, {
      code: 'EID20',
      promotion_id: promo.id,
      max_redemptions: 1,
    });
    await codes.update(c.shop, code.id, { active: false });
    await expect(codes.lookup(c.shop, 'EID20')).rejects.toThrow(
      'That code has been switched off.',
    );
    await db.promoCode.update({
      where: { id: code.id },
      data: { active: true, expires_at: new Date(Date.now() - 1000) },
    });
    await expect(codes.lookup(c.shop, 'EID20')).rejects.toThrow(
      'That code has expired.',
    );
    await db.promoCode.update({
      where: { id: code.id },
      data: { expires_at: null, redeemed_count: 1 },
    });
    await expect(codes.lookup(c.shop, 'EID20')).rejects.toThrow(
      'That code has already been used.',
    );
    const mine = await codes.issueUnique(db, {
      consumerId: c.shop,
      promotionId: promo.id,
      customerId: null,
      phone: '8801711000001',
    });
    await expect(
      codes.lookup(c.shop, mine.code, { phone: '8801711000002' }),
    ).rejects.toThrow('That code belongs to another customer.');
    expect(
      (await codes.lookup(c.shop, mine.code, { phone: '8801711000001' })).kind,
    ).toBe('UNIQUE');
    const theirs = await other();
    await expect(codes.lookup(theirs.consumer.id, 'EID20')).rejects.toThrow(
      'That code is not valid.',
    );
    await db.promotion.update({
      where: { id: promo.id },
      data: { is_active: false },
    });
    await expect(
      codes.lookup(c.shop, mine.code, { phone: '8801711000001' }),
    ).rejects.toThrow('The offer for that code is not running now.');
  });

  it('[BE-CAMP-125] {PromoCodeService.lookup} {PromoCodeService.redeem} (failure) a shop whose plan lost the campaigns feature cannot use its codes', async () => {
    const promo = await promotion();
    await codes.create(c.shop, null, { code: 'EID20', promotion_id: promo.id });
    const feature = { plan_id: c.w.tenant.plan.id, feature_key: 'campaigns' };
    await db.planFeature.deleteMany({
      where: feature,
    });
    await context.app
      .get(
        (await import('../../src/common/features/feature-cache')).FEATURE_CACHE,
        { strict: false },
      )
      .clear();
    try {
      await expect(codes.lookup(c.shop, 'EID20')).rejects.toThrow(
        'That code is not valid.',
      );
    } finally {
      await db.planFeature.create({ data: feature });
      await context.app
        .get(
          (await import('../../src/common/features/feature-cache'))
            .FEATURE_CACHE,
          { strict: false },
        )
        .clear();
    }
  });

  it('[BE-CAMP-126] {PromoCodeService.issueUnique} (happy-path) a single-use code is made for one person, valid and bound to them', async () => {
    const promo = await promotion();
    const customer = await c.customer();
    const code = await codes.issueUnique(db, {
      consumerId: c.shop,
      promotionId: promo.id,
      customerId: customer.id,
      phone: `88${customer.phone}`,
      prefix: 'eid',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(code).toMatchObject({
      kind: 'UNIQUE',
      max_redemptions: 1,
      customer_id: customer.id,
      redeemed_count: 0,
    });
    expect(code.code).toMatch(/^EID-[A-HJ-NP-Z2-9]{8}$/);
  });

  it('[BE-CAMP-127] {PromoCodeService.issueUnique} (failure) when every random code collides it gives up with a readable error', async () => {
    const promo = await promotion();
    const fake = {
      promoCode: {
        create: jest
          .fn()
          .mockRejectedValue(
            Object.assign(
              Object.create(
                (await import('@prisma/client')).Prisma
                  .PrismaClientKnownRequestError.prototype,
              ),
              { code: 'P2002' },
            ),
          ),
      },
    };
    await expect(
      codes.issueUnique(fake as never, {
        consumerId: c.shop,
        promotionId: promo.id,
        customerId: null,
        phone: '8801711000003',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(fake.promoCode.create).toHaveBeenCalledTimes(5);
  });

  it('[BE-CAMP-128] {PromoCodeService.redeem} {PromoCodeService.release} (happy-path) a sale uses a code once, and deleting the sale gives the use back', async () => {
    const promo = await promotion();
    const code = await codes.create(c.shop, null, {
      code: 'EID20',
      promotion_id: promo.id,
      max_redemptions: 1,
    });
    const variant = await c.w.stock({
      price: 100,
      batches: [{ qty: 5, cost: 10 }],
    });
    const sale = await c.w.sell([{ variant, qty: 1 }]);
    await db.$transaction((tx) =>
      codes.redeem(tx, {
        consumerId: c.shop,
        code: 'eid20',
        saleId: sale.id,
        promotionId: promo.id,
        customerId: null,
        phone: null,
        discount: 10,
      }),
    );
    expect(
      (await db.promoCode.findUniqueOrThrow({ where: { id: code.id } }))
        .redeemed_count,
    ).toBe(1);
    expect(
      await db.promoCodeRedemption.count({ where: { sale_id: sale.id } }),
    ).toBe(1);
    await db.$transaction((tx) => codes.release(tx, sale.id));
    expect(
      (await db.promoCode.findUniqueOrThrow({ where: { id: code.id } }))
        .redeemed_count,
    ).toBe(0);
    expect(await db.promoCodeRedemption.count()).toBe(0);
    await db.$transaction((tx) => codes.release(tx, sale.id));
  });

  it('[BE-CAMP-129] {PromoCodeService.redeem} (failure) a used-up code, another offer’s code and an unknown code cannot be redeemed, and two sales cannot both take the last use', async () => {
    const promo = await promotion();
    const otherPromo = await promotion();
    await codes.create(c.shop, null, {
      code: 'LAST',
      promotion_id: promo.id,
      max_redemptions: 1,
    });
    const variant = await c.w.stock({
      price: 100,
      batches: [{ qty: 5, cost: 10 }],
    });
    const s1 = await c.w.sell([{ variant, qty: 1 }]);
    const s2 = await c.w.sell([{ variant, qty: 1 }]);
    const input = (saleId: number, promotionId = promo.id) => ({
      consumerId: c.shop,
      code: 'LAST',
      saleId,
      promotionId,
      customerId: null,
      phone: null,
      discount: 1,
    });
    await expect(
      db.$transaction((tx) => codes.redeem(tx, input(s1.id, otherPromo.id))),
    ).rejects.toThrow('different offer');
    await expect(
      db.$transaction((tx) =>
        codes.redeem(tx, { ...input(s1.id), code: 'NOPE' }),
      ),
    ).rejects.toThrow('That code is not valid.');
    const results = await Promise.allSettled([
      db.$transaction((tx) => codes.redeem(tx, input(s1.id))),
      db.$transaction((tx) => codes.redeem(tx, input(s2.id))),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.promoCodeRedemption.count()).toBe(1);
    expect(
      (await db.promoCode.findFirstOrThrow({ where: { code: 'LAST' } }))
        .redeemed_count,
    ).toBe(1);
  });

  // ------------------------------------------------------------ short links

  it('[BE-CAMP-130] {ShortLinkService.createOffer} {ShortLinkService.click} {ShortLinkService.urlFor} (happy-path) a click is counted and sends the customer to the offer page with their code', async () => {
    const url = await links.createOffer(
      db,
      { consumerId: c.shop, phone: '8801711000001' },
      'https://shop.example/offer',
      'EID-ABCD2345',
    );
    const token = url.split('/c/')[1];
    expect(url).toBe(links.urlFor(token));
    const result = await links.click(token, 'Mozilla/5.0 (iPhone)');
    expect(result).toEqual({
      kind: 'redirect',
      url: 'https://shop.example/offer?promo=EID-ABCD2345',
    });
    await links.click(token, 'Mozilla/5.0 (iPhone)');
    const row = await db.shortLink.findUniqueOrThrow({ where: { token } });
    expect(row.click_count).toBe(2);
    expect(row.first_clicked_at).not.toBeNull();
    expect(await db.linkClick.count({ where: { short_link_id: row.id } })).toBe(
      2,
    );
  });

  it('[BE-CAMP-131] {ShortLinkService.click} (failure) crawlers are not counted; unknown, malformed and expired links open nothing', async () => {
    const url = await links.createOffer(
      db,
      { consumerId: c.shop },
      'https://shop.example/',
      null,
    );
    const token = url.split('/c/')[1];
    expect(await links.click(token, 'WhatsApp/2.23 preview')).toMatchObject({
      kind: 'redirect',
    });
    expect(
      (await db.shortLink.findUniqueOrThrow({ where: { token } })).click_count,
    ).toBe(0);
    expect(await links.click('nope', undefined)).toBeNull();
    expect(await links.click('x'.repeat(10), undefined)).toBeNull();
    expect(
      await links.click(
        token,
        undefined,
        new Date(Date.now() + 400 * 86_400_000),
      ),
    ).toBeNull();
  });

  it('[BE-CAMP-132] {ShortLinkService.createUnsubscribe} {ShortLinkService.click} {ShortLinkService.unsubscribe} (happy-path) opening the unsubscribe link changes nothing; pressing its button opts the number out', async () => {
    const url = await links.createUnsubscribe(db, {
      consumerId: c.shop,
      phone: '8801711000001',
    });
    const token = url.split('/c/')[1];
    expect(await links.click(token, undefined)).toEqual({
      kind: 'unsubscribe',
      shop_name: c.w.tenant.consumer.company_name,
    });
    expect(await db.smsOptOut.count()).toBe(0);
    expect(await links.unsubscribe(token)).toEqual({
      shop_name: c.w.tenant.consumer.company_name,
    });
    expect(
      await db.smsOptOut.findFirstOrThrow({ where: { consumer_id: c.shop } }),
    ).toMatchObject({ phone: '8801711000001', source: 'UNSUBSCRIBE_LINK' });
    await links.unsubscribe(token);
    expect(await db.smsOptOut.count()).toBe(1);
  });

  it('[BE-CAMP-133] {ShortLinkService.unsubscribe} (failure) an offer link, an unknown token and an expired link cannot opt anyone out', async () => {
    const offer = (
      await links.createOffer(
        db,
        { consumerId: c.shop, phone: '8801711000001' },
        'https://shop.example/',
        null,
      )
    ).split('/c/')[1];
    expect(await links.unsubscribe(offer)).toBeNull();
    expect(await links.unsubscribe('zzzzzzzzzz')).toBeNull();
    const unsub = (
      await links.createUnsubscribe(db, {
        consumerId: c.shop,
        phone: '8801711000001',
      })
    ).split('/c/')[1];
    expect(
      await links.unsubscribe(unsub, new Date(Date.now() + 400 * 86_400_000)),
    ).toBeNull();
    expect(await db.smsOptOut.count()).toBe(0);
  });

  it('[BE-CAMP-134] {ShortLinkService.createOffer} {ShortLinkService.createUnsubscribe} (failure) the database refuses an offer link to a non-web address', async () => {
    await expect(
      links.createOffer(
        db,
        { consumerId: c.shop },
        'javascript:alert(1)',
        null,
      ),
    ).rejects.toThrow();
    expect(await db.shortLink.count()).toBe(0);
  });

  // ---------------------------------------------------------------- settings

  it('[BE-CAMP-140] {CampaignSettingsService.get} {CampaignSettingsService.update} (happy-path) defaults are 7 days and 10:00 with no quiet hours; changes are kept', async () => {
    expect(await settings.get(c.shop)).toEqual({
      attribution_days: 7,
      automation_minute: 600,
      quiet_start_minute: null,
      quiet_end_minute: null,
    });
    const next = await settings.update(c.shop, {
      attribution_days: 14,
      quiet_start_minute: 1320,
      quiet_end_minute: 480,
    });
    expect(next).toEqual({
      attribution_days: 14,
      automation_minute: 600,
      quiet_start_minute: 1320,
      quiet_end_minute: 480,
    });
    expect(await settings.get(c.shop)).toEqual(next);
    expect(
      (
        await settings.update(c.shop, {
          quiet_start_minute: null,
          quiet_end_minute: null,
        })
      ).quiet_start_minute,
    ).toBeNull();
  });

  it('[BE-CAMP-141] {CampaignSettingsService.update} (failure) out-of-range days and times and half a quiet window are refused', async () => {
    await expect(
      settings.update(c.shop, { attribution_days: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      settings.update(c.shop, { attribution_days: 91 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      settings.update(c.shop, { automation_minute: 1440 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      settings.update(c.shop, { quiet_start_minute: 60 }),
    ).rejects.toThrow('Set both');
    await expect(
      settings.update(c.shop, {
        quiet_start_minute: 60,
        quiet_end_minute: 2000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[BE-CAMP-142] {CampaignSettingsService.get} {CampaignSettingsService.update} (cross-tenant) one shop’s settings do not change another’s', async () => {
    const theirs = await other();
    await settings.update(theirs.consumer.id, { attribution_days: 30 });
    expect((await settings.get(c.shop)).attribution_days).toBe(7);
    expect((await settings.get(theirs.consumer.id)).attribution_days).toBe(30);
  });

  it('[BE-CAMP-143] the public short-link routes: an offer redirects, an unsubscribe page asks first, junk is a 404 page', async () => {
    const offer = (
      await links.createOffer(
        db,
        { consumerId: c.shop },
        'https://shop.example/x',
        null,
      )
    ).split('/c/')[1];
    const server = context.app.getHttpServer();
    const go = await request(server)
      .get(`/c/${offer}`)
      .set('Host', 'localhost');
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://shop.example/x');
    expect(go.headers['x-robots-tag']).toContain('noindex');
    const unsub = (
      await links.createUnsubscribe(db, {
        consumerId: c.shop,
        phone: '8801711000009',
      })
    ).split('/c/')[1];
    const page = await request(server)
      .get(`/c/${unsub}`)
      .set('Host', 'localhost');
    expect(page.status).toBe(200);
    expect(page.text).toContain(`/api/v1/public/c/${unsub}/unsubscribe`);
    expect(await db.smsOptOut.count()).toBe(0);
    const done = await request(server)
      .post(`/api/v1/public/c/${unsub}/unsubscribe`)
      .set('Host', 'localhost');
    expect(done.status).toBe(201);
    expect(done.text).toContain('Done');
    expect(await db.smsOptOut.count()).toBe(1);
    const gone = await request(server)
      .get('/c/doesnotexist')
      .set('Host', 'localhost');
    expect(gone.status).toBe(404);
    expect(gone.text).toContain('no longer available');
    const bad = await request(server)
      .post('/api/v1/public/c/doesnotexist/unsubscribe')
      .set('Host', 'localhost');
    expect(bad.status).toBe(404);
  });
});
