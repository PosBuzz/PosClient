import { describe, expect, it } from "vitest";
import { countSegments } from "./sms-segments";
import {
  INVOICE_SAMPLE,
  invoiceTemplateProblem,
  renderInvoiceTemplate,
} from "./invoice-template";

// The same cases as backend/src/invoice/invoice-template.spec.ts: the screen and the server must agree.
const values = {
  shop: "Rahim Store",
  link: "https://pos.example/i/abcdefghijklmnopqrstuvwx",
  number: "S-0001",
  total: "Tk 1,250.00",
};
const ALLOWED = ["{shop}", "{link}", "{number}", "{total}"];

describe("invoice template", () => {
  it("[CO-INV-020] the standard message is one part with a real-length link", () => {
    const text = renderInvoiceTemplate(
      "Thanks for shopping at {shop}. Invoice: {link}",
      values,
    );
    expect(text).toBe(
      "Thanks for shopping at Rahim Store. Invoice: https://pos.example/i/abcdefghijklmnopqrstuvwx",
    );
    expect(countSegments(text).segments).toBe(1);
  });

  it("[CO-INV-021] fills every placeholder, cuts a long shop name and never rescans a value", () => {
    expect(
      renderInvoiceTemplate("{shop} {number} {total} {link}", values),
    ).toBe(`Rahim Store S-0001 Tk 1,250.00 ${values.link}`);
    const cut = renderInvoiceTemplate("{shop}", {
      ...values,
      shop: "A very long company name that goes on and on forever",
    });
    expect(cut.length).toBeLessThanOrEqual(30);
    expect(cut.endsWith("…")).toBe(true);
    expect(
      renderInvoiceTemplate("{shop} {link}", { ...values, shop: "{link}" }),
    ).toBe(`{link} ${values.link}`);
    expect(INVOICE_SAMPLE.shop).toBe("Your Shop");
  });

  it("[CO-INV-022] says why a text cannot be used, in the server's words", () => {
    expect(invoiceTemplateProblem("  ", 400, ALLOWED)).toBe(
      "The message cannot be empty.",
    );
    expect(invoiceTemplateProblem("x".repeat(401), 400, ALLOWED)).toBe(
      "The message can be at most 400 characters.",
    );
    expect(invoiceTemplateProblem("Thanks!", 400, ALLOWED)).toMatch(
      /must contain \{link\}/,
    );
    expect(invoiceTemplateProblem("{name} {link}", 400, ALLOWED)).toBe(
      "Unknown placeholder {name}. You can use {shop}, {link}, {number}, {total}.",
    );
    expect(invoiceTemplateProblem("Hi {shop} {link}", 400, ALLOWED)).toBeNull();
  });
});
