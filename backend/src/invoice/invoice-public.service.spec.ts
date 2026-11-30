import {
  InvoicePublicService,
  toPublicInvoice,
} from './invoice-public.service';
import { renderInvoiceGone, renderInvoicePage } from './invoice-page';

const TOKEN = 'abcdefghijklmnopqrstuvwx';
const DAY = 24 * 3600 * 1000;

const receipt = (extra: object = {}): any => ({
  storeName: 'Rahim <b>Store</b>',
  logoPath: 'https://cdn.example/logo.png',
  branchName: 'Main',
  branchAddress: 'Dhaka',
  branchPhone: '01711111111',
  branchEmail: 'shop@example.com',
  vatRegistrationNumber: 'BIN-1',
  currencySymbol: '৳',
  currencyPosition: 'before',
  saleNumber: 'SAL-1',
  saleDate: new Date('2026-11-30T10:00:00Z'),
  customerName: 'Ann',
  items: [
    {
      productName: 'Shirt',
      variantName: 'M',
      quantity: 2,
      unitPrice: 500,
      totalDiscount: 50,
      lineTotal: 950,
    },
  ],
  subtotal: 1000,
  discountAmount: 50,
  promotionDiscount: 0,
  shippingCost: 0,
  taxAmount: 0,
  totalAmount: 950,
  payments: [
    { method: 'Cash', amount: 500, date: new Date('2026-11-30T10:00:00Z') },
  ],
  receivedAmount: 500,
  dueAmount: 450,
  notes: '',
  footerTerms: 'No cash refunds',
  ...extra,
});

const saleRow = (extra: object = {}): any => ({
  items: [{ returned_quantity: 0 }],
  returns: [],
  return_summary: { total_refund: 0 },
  ...extra,
});

function setup(link: object | null) {
  const prisma: any = {
    invoiceLink: { findUnique: jest.fn().mockResolvedValue(link) },
  };
  const sales: any = {
    findOne: jest
      .fn()
      .mockResolvedValue({ sale_number: 'SAL-1', ...saleRow() }),
  };
  const salesPdf: any = {
    getSaleReceiptData: jest.fn().mockResolvedValue(receipt()),
    generateSaleReceiptPdf: jest
      .fn()
      .mockResolvedValue(Buffer.from('%PDF-1.4')),
  };
  return {
    prisma,
    sales,
    salesPdf,
    service: new InvoicePublicService(prisma, sales, salesPdf),
  };
}

const live = (extra: object = {}) => ({
  sale_id: 7,
  consumer_id: 5,
  token: TOKEN,
  revoked_at: null,
  expires_at: new Date(Date.now() + DAY),
  sale: { deleted_at: null, sale_type: 'sale' },
  ...extra,
});

describe('InvoicePublicService (unit)', () => {
  it('[BE-INV-080] a live link returns the invoice of its sale', async () => {
    const { service, sales } = setup(live());
    const found = await service.find(TOKEN);
    expect(found).toMatchObject({ found: true, saleId: 7, consumerId: 5 });
    expect(sales.findOne).toHaveBeenCalledWith(7, 5);
  });

  it('[BE-INV-081] unknown, revoked, expired, deleted-sale and junk tokens all look the same: not found', async () => {
    for (const link of [
      null,
      live({ revoked_at: new Date() }),
      live({ expires_at: new Date(Date.now() - 1000) }),
      live({ sale: { deleted_at: new Date(), sale_type: 'sale' } }),
      live({ sale: { deleted_at: null, sale_type: 'quotation' } }),
    ]) {
      const { service } = setup(link);
      expect(await service.find(TOKEN)).toEqual({ found: false });
      expect(await service.pdf(TOKEN)).toBeNull();
    }
    const { service, prisma } = setup(live());
    expect(await service.find('42')).toEqual({ found: false });
    expect(prisma.invoiceLink.findUnique).not.toHaveBeenCalled();
  });

  it('[BE-INV-082] the PDF comes from the receipt PDF service for the same sale', async () => {
    const { service, salesPdf } = setup(live());
    const file = await service.pdf(TOKEN);
    expect(file?.filename).toBe('invoice-SAL-1.pdf');
    expect(file?.buffer.toString()).toBe('%PDF-1.4');
    expect(salesPdf.generateSaleReceiptPdf).toHaveBeenCalledTimes(1);
  });

  it('[BE-INV-083] a sale that cannot be loaded is treated as gone, not as an error', async () => {
    const { service, sales } = setup(live());
    sales.findOne.mockRejectedValue(new Error('Sale not found'));
    expect(await service.find(TOKEN)).toEqual({ found: false });
    expect(await service.pdf(TOKEN)).toBeNull();
  });
});

describe('toPublicInvoice and the page', () => {
  const expires = new Date('2028-11-30T00:00:00Z');

  it('[BE-INV-084] shows totals, payment status and due from the receipt data', () => {
    const view = toPublicInvoice(saleRow(), receipt(), expires);
    expect(view.invoice).toMatchObject({
      number: 'SAL-1',
      total: 950,
      paid: 500,
      due: 450,
      payment_status: 'partial',
    });
    expect(
      toPublicInvoice(
        saleRow(),
        receipt({ receivedAmount: 950, dueAmount: 0 }),
        expires,
      ).invoice.payment_status,
    ).toBe('paid');
    expect(
      toPublicInvoice(
        saleRow(),
        receipt({ receivedAmount: 0, dueAmount: 950 }),
        expires,
      ).invoice.payment_status,
    ).toBe('due');
    expect(view.expires_at).toBe(expires.toISOString());
  });

  it('[BE-INV-085] updates after a return: returned quantity per line, the returns block and the total after refunds', () => {
    const view = toPublicInvoice(
      saleRow({
        items: [{ returned_quantity: 1 }],
        returns: [
          {
            return_number: 'RET-1',
            return_date: new Date('2026-12-01T00:00:00Z'),
            total_refund: 475,
            total_exchange: 0,
            reason: 'size',
          },
        ],
        return_summary: { total_refund: 475 },
      }),
      receipt(),
      expires,
    );
    expect(view.invoice.items[0].returned_quantity).toBe(1);
    expect(view.returns).toEqual([
      {
        number: 'RET-1',
        date: '2026-12-01T00:00:00.000Z',
        refund: 475,
        exchange: 0,
        reason: 'size',
      },
    ]);
    expect(view.returned_total).toBe(475);
    expect(view.net_total).toBe(475);
    const html = renderInvoicePage(view, '/i/x/pdf');
    expect(html).toContain('Returns and exchanges');
    expect(html).toContain('1 returned');
    expect(html).toContain('RET-1');
  });

  it('[BE-INV-086] the page is noindex, has the PDF link and escapes the shop and customer text', () => {
    const view = toPublicInvoice(
      saleRow(),
      receipt({ customerName: '<script>alert(1)</script>' }),
      expires,
    );
    const html = renderInvoicePage(view, '/i/abc/pdf');
    expect(html).toContain(
      '<meta name="robots" content="noindex,nofollow,noarchive">',
    );
    expect(html).toContain('href="/i/abc/pdf"');
    expect(html).toContain('Download PDF');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>Store</b>');
    expect(html).toContain('Rahim &lt;b&gt;Store&lt;/b&gt;');
    expect(html).toContain('Partly paid');
    expect(html).toContain('Amount due');
    expect(html).toContain('৳450.00');
  });

  it('[BE-INV-087] only an http(s) logo is put in an image tag', () => {
    const view = toPublicInvoice(
      saleRow(),
      receipt({ logoPath: 'javascript:alert(1)' }),
      expires,
    );
    expect(renderInvoicePage(view, '/p')).not.toContain('<img');
  });

  it('[BE-INV-088] the "gone" page says so, and is noindex too', () => {
    const html = renderInvoiceGone();
    expect(html).toContain('This invoice is no longer available');
    expect(html).toContain('noindex');
  });
});

describe('invoice page, every optional part', () => {
  const expires = new Date('2028-11-30T00:00:00Z');
  const bare = (): any => ({
    shop: {
      name: 'Shop',
      logo_url: '',
      branch_name: '',
      address: '',
      phone: '',
      email: '',
      vat_registration_number: '',
    },
    invoice: {
      number: 'S-1',
      date: '2026-11-30T00:00:00.000Z',
      customer_name: '',
      currency_symbol: 'Tk',
      currency_position: 'after',
      items: [
        {
          name: 'Pen',
          variant: '',
          quantity: 1,
          unit_price: 10,
          discount: 0,
          line_total: 10,
          returned_quantity: 0,
        },
      ],
      subtotal: 10,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 10,
      paid: 10,
      due: 0,
      payment_status: 'paid',
      payments: [],
      notes: '',
      footer: '',
    },
    returns: [],
    returned_total: 0,
    net_total: 10,
    expires_at: expires.toISOString(),
  });

  it('[BE-INV-089] a bare invoice leaves out every empty part and puts the currency after the amount', () => {
    const html = renderInvoicePage(bare(), '/p');
    expect(html).toContain('10.00 Tk');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('Customer');
    expect(html).not.toContain('Amount due');
    expect(html).not.toContain('Shipping');
    expect(html).not.toContain('Returns and exchanges');
    expect(html).not.toContain('returned');
  });

  it('[BE-INV-090] a full invoice shows contact, variant, discounts, shipping, tax, notes, footer and exchanges', () => {
    const view = bare();
    view.shop = {
      ...view.shop,
      branch_name: 'Main',
      address: 'Dhaka',
      phone: '017',
      email: 'a@b.c',
    };
    view.invoice = {
      ...view.invoice,
      customer_name: 'Ann',
      currency_position: 'before',
      currency_symbol: '৳',
      discount: 5,
      shipping: 3,
      tax: 2,
      due: 4,
      paid: 6,
      payment_status: 'weird',
      notes: 'Fragile',
      footer: 'Terms',
    };
    view.invoice.items[0] = {
      ...view.invoice.items[0],
      variant: 'Blue',
      discount: 1,
    };
    view.returns = [
      {
        number: 'R-1',
        date: '2026-12-01T00:00:00.000Z',
        refund: 0,
        exchange: 7,
        reason: '',
      },
    ];
    const html = renderInvoicePage(view, '/p');
    for (const text of [
      'Main · Dhaka · 017 · a@b.c',
      'Blue',
      'discount ৳1.00',
      'Discount',
      'Shipping',
      'Tax',
      'Amount due',
      'Payment due',
      'Fragile',
      'Terms',
      'exchange ৳7.00',
      'Customer',
    ]) {
      expect(html).toContain(text);
    }
  });
});
