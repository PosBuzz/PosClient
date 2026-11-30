import { InvoiceDispatchService } from './invoice-dispatch.service';

jest.mock('../common/features/entitlements', () => ({
  loadEffectiveFeatures: jest.fn(),
}));
import { loadEffectiveFeatures } from '../common/features/entitlements';

const sale = (extra: object = {}) => ({
  id: 7,
  sale_number: 'SAL-1',
  branch_id: 2,
  customer_id: 4,
  customer_name: 'Ann',
  customer_phone: null,
  customer_email: null,
  total_amount: 1250,
  customer: { name: 'Ann', phone: '01712345678', email: 'ann@example.com' },
  consumer: { company_name: 'Rahim Store', email: 'shop@example.com' },
  ...extra,
});

function setup(
  over: { settings?: object; balance?: number; sale?: object | null } = {},
) {
  (loadEffectiveFeatures as jest.Mock).mockResolvedValue(
    new Map([
      ['messaging.sms', {}],
      ['messaging.email', {}],
    ]),
  );
  const prisma: any = {
    sale: {
      findFirst: jest
        .fn()
        .mockResolvedValue(over.sale === null ? null : sale(over.sale ?? {})),
    },
    creditBalance: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ balance_poisha: over.balance ?? 5000 }),
    },
    invoiceLink: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: any) => ({
        id: 1,
        revoked_at: null,
        ...data,
      })),
    },
    invoiceDelivery: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const settings: any = {
    effective: jest.fn().mockResolvedValue({
      enabled: null,
      channel: 'SMS',
      excludeWalkIn: false,
      disabledBranchIds: [],
      template: null,
      senderId: null,
      sendOnReturn: false,
      ...over.settings,
    }),
  };
  const sms: any = {
    send: jest.fn().mockResolvedValue({
      status: 'accepted',
      messageId: '1',
      messageStatus: 'QUEUED',
    }),
  };
  const email: any = {
    send: jest.fn().mockResolvedValue({ status: 'queued' }),
  };
  const compliance: any = { isOptedOut: jest.fn().mockResolvedValue(false) };
  const config: any = {
    invoiceBaseUrl: 'https://inv.example',
    emailFrom: 'PosBuzz <no-reply@mail.posbuzz.store>',
  };
  const service = new InvoiceDispatchService(
    prisma,
    config,
    settings,
    sms,
    email,
    compliance,
  );
  return { prisma, settings, sms, email, compliance, service };
}

describe('InvoiceDispatchService (unit)', () => {
  it('[BE-INV-050] a sale with a phone sends one transactional SMS with the link, keyed per sale', async () => {
    const { sms, service } = setup();
    const result = await service.onSaleCreated(5, 7);
    expect(result).toMatchObject({ skipped: null, sms: 'queued', email: null });
    expect(sms.send).toHaveBeenCalledTimes(1);
    const call = sms.send.mock.calls[0][0];
    expect(call).toMatchObject({
      consumerId: 5,
      to: '8801712345678',
      type: 'T',
      idempotencyKey: 'invoice:7:sms',
      purpose: 'invoice',
    });
    expect(call.body).toMatch(
      /^Thanks for shopping at Rahim Store\. Invoice: https:\/\/inv\.example\/i\/[0-9A-Za-z]{24}$/,
    );
    expect(result.link).toContain('https://inv.example/i/');
  });

  it('[BE-INV-051] the link is made once per sale and never contains the sale id as its token', async () => {
    const { prisma, service } = setup();
    await service.onSaleCreated(5, 7);
    const data = prisma.invoiceLink.create.mock.calls[0][0].data;
    expect(data.sale_id).toBe(7);
    expect(data.token).not.toBe('7');
    expect(data.token).toHaveLength(24);
    const days = (data.expires_at.getTime() - Date.now()) / (24 * 3600 * 1000);
    expect(Math.round(days)).toBe(730);
  });

  it('[BE-INV-052] an existing link is reused (a second message about the same sale carries the same address)', async () => {
    const { prisma, sms, service } = setup();
    prisma.invoiceLink.findUnique.mockResolvedValue({
      id: 1,
      token: 'A'.repeat(24),
      revoked_at: null,
    });
    await service.onSaleCreated(5, 7);
    expect(prisma.invoiceLink.create).not.toHaveBeenCalled();
    expect(sms.send.mock.calls[0][0].body).toContain(`/i/${'A'.repeat(24)}`);
  });

  it('[BE-INV-053] the shop template and sender ID are used', async () => {
    const { sms, service } = setup({
      settings: { template: 'Bill {number} {total} {link}', senderId: 'RAHIM' },
    });
    await service.onSaleCreated(5, 7);
    const call = sms.send.mock.calls[0][0];
    expect(call.body).toMatch(/^Bill SAL-1 Tk 1,250\.00 https:/);
    expect(call.senderId).toBe('RAHIM');
  });

  it('[BE-INV-054] nothing is sent, and no link is made, when the shop switched invoices off or there is no credit under the default rule', async () => {
    for (const [settings, balance, why] of [
      [{ enabled: false }, 5000, 'disabled'],
      [{}, 0, 'no_balance_default_off'],
    ] as const) {
      const { prisma, sms, service } = setup({ settings, balance });
      const result = await service.onSaleCreated(5, 7);
      expect(result).toEqual({
        skipped: why,
        sms: null,
        email: null,
        link: null,
      });
      expect(sms.send).not.toHaveBeenCalled();
      expect(prisma.invoiceLink.create).not.toHaveBeenCalled();
    }
  });

  it('[BE-INV-055] switched on with no credit it still tries, and the message log gets "no balance" (stop at zero)', async () => {
    const { sms, service } = setup({ settings: { enabled: true }, balance: 0 });
    sms.send.mockResolvedValue({
      status: 'no_balance',
      messageId: '9',
      neededPoisha: 75,
      availablePoisha: 0,
    });
    const result = await service.onSaleCreated(5, 7);
    expect(result.sms).toBe('no_balance');
  });

  it('[BE-INV-056] a customer who opted out is not messaged', async () => {
    const { sms, compliance, service } = setup();
    compliance.isOptedOut.mockResolvedValue(true);
    const result = await service.onSaleCreated(5, 7);
    expect(result.sms).toBe('opted_out');
    expect(compliance.isOptedOut).toHaveBeenCalledWith(5, '8801712345678');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('[BE-INV-057] a deleted or other-shop sale is skipped', async () => {
    const { sms, service } = setup({ sale: null });
    expect(await service.onSaleCreated(5, 7)).toMatchObject({
      skipped: 'sale_missing',
    });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('[BE-INV-058] a phone that is not a Bangladeshi mobile reports invalid_number and sends nothing', async () => {
    const { sms, service } = setup({
      sale: { customer: { name: 'Ann', phone: '12345', email: null } },
    });
    const result = await service.onSaleCreated(5, 7);
    expect(result.sms).toBe('invalid_number');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('[BE-INV-059] the sale phone is used when there is no customer record', async () => {
    const { sms, service } = setup({
      sale: {
        customer: null,
        customer_id: null,
        customer_phone: '01912345678',
      },
    });
    await service.onSaleCreated(5, 7);
    expect(sms.send.mock.calls[0][0].to).toBe('8801912345678');
  });

  it('[BE-INV-060] the email channel claims the mail first, then sends it with the shop as sender and its address as reply-to', async () => {
    const { prisma, email, sms, service } = setup({
      settings: { channel: 'EMAIL' },
    });
    const result = await service.onSaleCreated(5, 7);
    expect(result).toMatchObject({ sms: null, email: 'queued' });
    expect(sms.send).not.toHaveBeenCalled();
    expect(prisma.invoiceDelivery.createMany).toHaveBeenCalledWith({
      data: [
        {
          consumer_id: 5,
          sale_id: 7,
          idempotency_key: 'invoice:7:email',
          channel: 'EMAIL',
        },
      ],
      skipDuplicates: true,
    });
    const [message, options] = email.send.mock.calls[0];
    expect(message).toMatchObject({
      to: 'ann@example.com',
      from: '"Rahim Store" <no-reply@mail.posbuzz.store>',
      replyTo: 'shop@example.com',
      kind: 'invoice',
      stream: 'transactional',
    });
    expect(message.html).toContain('https://inv.example/i/');
    expect(options).toEqual({ idempotencyKey: 'invoice:7:email' });
  });

  it('[BE-INV-061] a repeated event does not send the mail twice', async () => {
    const { prisma, email, service } = setup({
      settings: { channel: 'EMAIL' },
    });
    prisma.invoiceDelivery.createMany.mockResolvedValue({ count: 0 });
    const result = await service.onSaleCreated(5, 7);
    expect(result.email).toBe('duplicate');
    expect(email.send).not.toHaveBeenCalled();
  });

  it('[BE-INV-062] a failed mail frees its claim so the retry can send it', async () => {
    const { prisma, email, service } = setup({
      settings: { channel: 'EMAIL' },
    });
    email.send.mockRejectedValue(new Error('smtp down'));
    await expect(service.onSaleCreated(5, 7)).rejects.toThrow('smtp down');
    expect(prisma.invoiceDelivery.deleteMany).toHaveBeenCalledWith({
      where: { idempotency_key: 'invoice:7:email' },
    });
  });

  it('[BE-INV-063] a suppressed address is reported and its claim is freed', async () => {
    const { prisma, email, service } = setup({
      settings: { channel: 'EMAIL' },
    });
    email.send.mockResolvedValue({ status: 'suppressed' });
    expect((await service.onSaleCreated(5, 7)).email).toBe('suppressed');
    expect(prisma.invoiceDelivery.deleteMany).toHaveBeenCalled();
  });

  it('[BE-INV-064] both channels send both', async () => {
    const { sms, email, service } = setup({ settings: { channel: 'BOTH' } });
    const result = await service.onSaleCreated(5, 7);
    expect(result).toMatchObject({ sms: 'queued', email: 'queued' });
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('[BE-INV-065] after a return nothing is sent unless the shop asked for updates, then the message is the fixed "updated" text with a per-return key', async () => {
    const off = setup({ settings: { enabled: true } });
    expect(await off.service.onSaleReturned(5, 7, 3)).toMatchObject({
      skipped: 'return_updates_off',
    });
    expect(off.sms.send).not.toHaveBeenCalled();

    const on = setup({ settings: { sendOnReturn: true } });
    await on.service.onSaleReturned(5, 7, 3);
    const call = on.sms.send.mock.calls[0][0];
    expect(call.idempotencyKey).toBe('invoice:7:return:3:sms');
    expect(call.body).toMatch(
      /^Rahim Store: your invoice SAL-1 was updated\. https:\/\/inv\.example\/i\//,
    );
  });

  it('[BE-INV-066] a person pressing Resend ignores the off switches but uses the key from the screen', async () => {
    const { sms, service } = setup({
      settings: { enabled: false, excludeWalkIn: true, disabledBranchIds: [2] },
    });
    const result = await service.resend(5, 7, 'abcd1234');
    expect(result.sms).toBe('queued');
    expect(sms.send.mock.calls[0][0].idempotencyKey).toBe(
      'invoice:7:resend:abcd1234:sms',
    );
  });

  it('[BE-INV-067] sms outcomes map to what the shop sees', async () => {
    const { sms, service } = setup();
    sms.send.mockResolvedValue({ status: 'no_sender' });
    expect((await service.onSaleCreated(5, 7)).sms).toBe('not_available');
    sms.send.mockResolvedValue({
      status: 'blocked',
      scope: 'shop',
      reason: 'paused',
    });
    expect((await service.onSaleCreated(5, 7)).sms).toBe('blocked');
    sms.send.mockResolvedValue({
      status: 'duplicate',
      messageId: '1',
      messageStatus: 'SENT',
    });
    expect((await service.onSaleCreated(5, 7)).sms).toBe('duplicate');
    sms.send.mockResolvedValue({
      status: 'accepted',
      messageId: '1',
      messageStatus: 'SENT',
    });
    expect((await service.onSaleCreated(5, 7)).sms).toBe('sent');
  });
});
