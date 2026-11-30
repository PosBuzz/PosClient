import { BadRequestException } from '@nestjs/common';

/** The system default: one segment in English (PLAN 24, cost-conscious template) */
export const DEFAULT_INVOICE_TEMPLATE =
  'Thanks for shopping at {shop}. Invoice: {link}';

/** Text of the "invoice updated" message after a return or exchange. Not editable: it must always carry the link. */
export const INVOICE_UPDATED_TEMPLATE =
  '{shop}: your invoice {number} was updated. {link}';

export const INVOICE_TEMPLATE_MAX = 400;
export const INVOICE_PLACEHOLDERS = [
  '{shop}',
  '{link}',
  '{number}',
  '{total}',
] as const;

/** The longest shop name put into a message, so a long company name cannot push the text into a second segment by itself */
const SHOP_NAME_MAX = 30;

export interface InvoiceTemplateValues {
  shop: string;
  link: string;
  number: string;
  total: string;
}

/** Throws a readable 400 when the shop's template cannot be used. */
export function validateInvoiceTemplate(template: string): string {
  const text = template.trim();
  if (!text) {
    throw new BadRequestException('The message cannot be empty.');
  }
  if (text.length > INVOICE_TEMPLATE_MAX) {
    throw new BadRequestException(
      `The message can be at most ${INVOICE_TEMPLATE_MAX} characters.`,
    );
  }
  if (!text.includes('{link}')) {
    throw new BadRequestException(
      'The message must contain {link}, the place where the invoice link goes.',
    );
  }
  const unknown = Array.from(text.matchAll(/\{[^{}]*\}/g), (m) => m[0]).filter(
    (found) => !(INVOICE_PLACEHOLDERS as readonly string[]).includes(found),
  );
  if (unknown.length) {
    throw new BadRequestException(
      `Unknown placeholder ${unknown[0]}. You can use ${INVOICE_PLACEHOLDERS.join(', ')}.`,
    );
  }
  return text;
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** Fills the placeholders. A value is never re-scanned, so a shop named "{link}" cannot inject anything. */
export function renderInvoiceTemplate(
  template: string,
  values: InvoiceTemplateValues,
): string {
  const map: Record<string, string> = {
    '{shop}': clip(values.shop.trim(), SHOP_NAME_MAX),
    '{link}': values.link,
    '{number}': values.number,
    '{total}': values.total,
  };
  return template.replace(
    /\{(shop|link|number|total)\}/g,
    (found) => map[found],
  );
}
