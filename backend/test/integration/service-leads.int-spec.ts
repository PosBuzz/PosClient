import { NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PortfolioLeadType } from '@prisma/client';
import { CreatePortfolioLeadDto } from '../../src/portfolio/dto/portfolio-lead.dto';
import { PortfolioLeadService } from '../../src/portfolio/services/portfolio-lead.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { getPrisma, resetDb, disconnect } from '../helpers/db';

describe('portfolio lead persistence', () => {
  const db = getPrisma();
  const service = new PortfolioLeadService(db as unknown as PrismaService);
  const dto = {
    type: PortfolioLeadType.DEMO,
    name: '  Ali  ',
    email: ' ALI@EXAMPLE.TEST ',
    phone: ' 123 ',
    business_name: ' Shop ',
    industry: ' Retail ',
    locations: ' 2 ',
    message: ' Demo please ',
    source_page: ' /demo ',
  };
  beforeEach(resetDb);
  afterAll(disconnect);

  it('[BE-LEAD-100] {PortfolioLeadService.create} trims contact fields and discards honeypot submissions without storing them', async () => {
    expect(await service.create(dto)).toEqual({ success: true });
    const row = await db.portfolioLead.findFirstOrThrow();
    expect(row).toMatchObject({
      name: 'Ali',
      email: 'ali@example.test',
      phone: '123',
      business_name: 'Shop',
      industry: 'Retail',
      locations: '2',
      message: 'Demo please',
      source_page: '/demo',
      status: 'NEW',
    });
    expect(await service.create({ ...dto, company_website: 'bot' })).toEqual({
      success: true,
    });
    expect(await db.portfolioLead.count()).toBe(1);
  });

  it('[BE-LEAD-101] {PortfolioLeadService.findAll} {PortfolioLeadService.update} filters case-insensitive contact search, status and type and persists trimmed notes', async () => {
    await service.create(dto);
    await service.create({
      ...dto,
      name: 'Other',
      email: 'other@example.test',
      business_name: 'Elsewhere',
    });
    const mine = (await service.findAll({ search: 'aLi' }))[0];
    expect(mine.email).toBe('ali@example.test');
    expect(
      await service.update(mine.id, { status: 'WON', notes: '  Sold  ' }),
    ).toMatchObject({ id: mine.id, status: 'WON', notes: 'Sold' });
    expect(
      await db.portfolioLead.findUniqueOrThrow({ where: { id: mine.id } }),
    ).toMatchObject({ status: 'WON', notes: 'Sold' });
    expect(
      (
        await service.findAll({ status: 'WON', type: dto.type, search: 'SHOP' })
      ).map((row) => row.id),
    ).toEqual([mine.id]);
    expect(await service.findAll({ status: 'NEW', search: 'ALI' })).toEqual([]);
    expect(await service.update(mine.id, { notes: '   ' })).toMatchObject({
      notes: null,
      status: 'WON',
    });
  });

  it('[BE-LEAD-102] {PortfolioLeadService.stats} counts each status and the fixed seven-day window', async () => {
    jest.useFakeTimers({
      now: new Date('2026-03-15T10:00:00Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    try {
      await service.create(dto);
      const row = await db.portfolioLead.findFirstOrThrow();
      await db.portfolioLead.update({
        where: { id: row.id },
        data: { created_at: new Date('2026-03-08T10:00:00Z') },
      });
      await service.create({ ...dto, email: 'won@example.test' });
      const won = await db.portfolioLead.findFirstOrThrow({
        where: { email: 'won@example.test' },
      });
      await service.update(won.id, { status: 'WON' });
      await db.portfolioLead.update({
        where: { id: won.id },
        data: { created_at: new Date('2026-03-08T09:59:59.999Z') },
      });
      expect(await service.stats()).toEqual({
        total: 2,
        new: 1,
        won: 1,
        last_7_days: 1,
        by_status: { NEW: 1, WON: 1 },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('[BE-LEAD-103] {PortfolioLeadService.remove} {PortfolioLeadService.update} missing leads return 404 and preserve other records', async () => {
    await service.create(dto);
    const row = await db.portfolioLead.findFirstOrThrow();
    expect(await service.remove(row.id)).toEqual({ success: true });
    expect(await db.portfolioLead.count()).toBe(0);
    for (const action of [
      () => service.remove(row.id),
      () => service.update(row.id, { status: 'WON' }),
    ]) {
      const error = await action().catch((e) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.getStatus()).toBe(404);
      expect(error.message).toBe('Lead not found');
      expect(await db.portfolioLead.count()).toBe(0);
    }
  });

  it('[BE-LEAD-104] {PortfolioLeadService.create} saves a callback request with no email, flags a repeat from the same number and finds it by phone', async () => {
    const callback = {
      type: PortfolioLeadType.DEMO,
      name: 'Rafi',
      phone: ' 01711-000000 ',
      industry: 'Pharmacy',
    };
    await service.create(callback);
    await service.create({ ...callback, phone: '+8801711000000' });
    const rows = await db.portfolioLead.findMany({ orderBy: { id: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      email: null,
      phone: '01711-000000',
      notes: null,
    });
    expect(rows[1].notes).toBe(
      'Repeat request: 1 earlier in the last 24 hours.',
    );
    expect(
      (await service.findAll({ search: '01711-000000' })).map((r) => r.id),
    ).toEqual([rows[0].id]);
  });

  it('[BE-LEAD-105] {PortfolioLeadService.create} emails the sales address about a new request and still saves the lead when the alert fails', async () => {
    await db.portfolioSetting.create({
      data: {
        id: 1,
        site_name: 'PosBuzz',
        title: 't',
        description: 'd',
        url: 'https://example.test',
        og_image: 'o',
        author: 'a',
        contact_email: 'c@example.test',
        sales_email: 'sales@example.test',
        phone: '1',
        keywords: [],
      },
    });
    const send = jest.fn().mockResolvedValue({ status: 'queued' });
    const alerting = new PortfolioLeadService(
      db as unknown as PrismaService,
      {
        send,
      } as never,
    );
    await alerting.create({
      type: PortfolioLeadType.DEMO,
      name: 'Nadia <b>',
      phone: '01811000000',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      to: 'sales@example.test',
      kind: 'portfolio-lead',
    });
    expect(send.mock.calls[0][0].html).not.toContain('<b>');

    const failing = new PortfolioLeadService(
      db as unknown as PrismaService,
      {
        send: jest.fn().mockRejectedValue(new Error('mail down')),
      } as never,
    );
    expect(
      await failing.create({
        type: PortfolioLeadType.DEMO,
        name: 'Karim',
        phone: '01911000000',
      }),
    ).toEqual({ success: true });
    expect(await db.portfolioLead.count()).toBe(2);
  });

  it('[BE-LEAD-106] {CreatePortfolioLeadDto} requires a phone number in a valid format and makes the email optional', async () => {
    const errorsFor = async (body: object) =>
      (await validate(plainToInstance(CreatePortfolioLeadDto, body))).map(
        (e) => e.property,
      );
    const base = { type: 'DEMO', name: 'Ali' };
    expect(await errorsFor({ ...base, phone: '01711-000000' })).toEqual([]);
    expect(await errorsFor({ ...base, phone: '+880 1711 000000' })).toEqual([]);
    expect(await errorsFor(base)).toEqual(['phone']);
    expect(await errorsFor({ ...base, phone: 'bad' })).toEqual(['phone']);
    expect(await errorsFor({ ...base, phone: '12345' })).toEqual(['phone']);
    expect(
      await errorsFor({ ...base, phone: '01711000000', email: 'not-an-email' }),
    ).toEqual(['email']);
  });
});
