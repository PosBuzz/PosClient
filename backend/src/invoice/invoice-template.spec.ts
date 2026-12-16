import { BadRequestException } from '@nestjs/common';
import { countSegments } from '../sms/sms-segments';
import {
  DEFAULT_INVOICE_TEMPLATE,
  INVOICE_TEMPLATE_MAX,
  INVOICE_UPDATED_TEMPLATE,
  renderInvoiceTemplate,
  validateInvoiceTemplate,
} from './invoice-template';

const values = {
  shop: 'Rahim Store',
  link: 'https://pos.example/i/abcdefghijklmnopqrstuvwx',
  number: 'S-0001',
  total: 'Tk 1,250.00',
};

describe('invoice template', () => {
  it('[BE-INV-010] the default message is one segment with a realistic link', () => {
    const text = renderInvoiceTemplate(DEFAULT_INVOICE_TEMPLATE, values);
    expect(text).toBe(
      'Thanks for shopping at Rahim Store. Invoice: https://pos.example/i/abcdefghijklmnopqrstuvwx',
    );
    expect(countSegments(text).segments).toBe(1);
  });

  it('[BE-INV-011] fills every placeholder and leaves the rest of the text alone', () => {
    expect(
      renderInvoiceTemplate('{shop} {number} {total} {link} {shop}', values),
    ).toBe(`Rahim Store S-0001 Tk 1,250.00 ${values.link} Rahim Store`);
  });

  it('[BE-INV-012] a long shop name is cut so it cannot fill the message', () => {
    const text = renderInvoiceTemplate('{shop}', {
      ...values,
      shop: 'A very long company name that goes on and on forever',
    });
    expect(text.length).toBeLessThanOrEqual(30);
    expect(text.endsWith('…')).toBe(true);
  });

  it('[BE-INV-013] a value is never scanned again for placeholders', () => {
    const text = renderInvoiceTemplate('{shop} {link}', {
      ...values,
      shop: '{link}',
    });
    expect(text).toBe(`{link} ${values.link}`);
  });

  it('[BE-INV-014] refuses an empty template, one without {link}, one with an unknown placeholder and one that is too long', () => {
    expect(() => validateInvoiceTemplate('   ')).toThrow(BadRequestException);
    expect(() => validateInvoiceTemplate('Thanks!')).toThrow(/\{link\}/);
    expect(() => validateInvoiceTemplate('Hi {name} {link}')).toThrow(
      /Unknown placeholder \{name\}/,
    );
    expect(() =>
      validateInvoiceTemplate(`{link} ${'x'.repeat(INVOICE_TEMPLATE_MAX)}`),
    ).toThrow(/at most 400/);
    expect(validateInvoiceTemplate('  Thanks {shop} {link}  ')).toBe(
      'Thanks {shop} {link}',
    );
  });

  it('[BE-INV-015] the "invoice updated" text carries the link and the number', () => {
    expect(renderInvoiceTemplate(INVOICE_UPDATED_TEMPLATE, values)).toBe(
      `Rahim Store: your invoice S-0001 was updated. ${values.link}`,
    );
  });
});
