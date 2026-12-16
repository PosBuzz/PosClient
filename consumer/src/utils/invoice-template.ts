/**
 * The digital-invoice text, as the shop sees it while editing. A port of backend/src/invoice/invoice-template.ts
 * (docs/online-store/PLAN.md section 24); invoice-template.test.ts holds the cases both must agree on. The server fills in
 * the real link and sale when it sends.
 */
const SHOP_NAME_MAX = 30;

export const INVOICE_SAMPLE = {
  shop: "Your Shop",
  number: "SAL-20261130-0001",
  total: "Tk 1,250.00",
};

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** Fills {shop} {link} {number} {total}; a value is never scanned again, so a shop named "{link}" injects nothing. */
export function renderInvoiceTemplate(
  template: string,
  values: { shop: string; link: string; number: string; total: string },
): string {
  const map: Record<string, string> = {
    "{shop}": clip(values.shop.trim(), SHOP_NAME_MAX),
    "{link}": values.link,
    "{number}": values.number,
    "{total}": values.total,
  };
  return template.replace(
    /\{(shop|link|number|total)\}/g,
    (found) => map[found],
  );
}

/** A short reason the text cannot be saved, or null when it can */
export function invoiceTemplateProblem(
  template: string,
  max: number,
  allowed: string[],
): string | null {
  const text = template.trim();
  if (!text) return "The message cannot be empty.";
  if (text.length > max) return `The message can be at most ${max} characters.`;
  if (!text.includes("{link}")) {
    return "The message must contain {link}, the place where the invoice link goes.";
  }
  const unknown = Array.from(text.matchAll(/\{[^{}]*\}/g), (m) => m[0]).find(
    (found) => !allowed.includes(found),
  );
  return unknown
    ? `Unknown placeholder ${unknown}. You can use ${allowed.join(", ")}.`
    : null;
}
