import { describe, expect, it } from "vitest";
import { describeResend } from "./invoice-resend";

const result = (over = {}) => ({
  skipped: null,
  sms: null,
  email: null,
  link: "https://pos.example/i/x",
  ...over,
});

describe("describeResend", () => {
  it("[CO-INV-030] sent and queued messages are good news, one sentence per channel", () => {
    expect(describeResend(result({ sms: "queued" }))).toEqual({
      ok: true,
      text: "SMS on its way.",
    });
    expect(describeResend(result({ sms: "sent", email: "queued" }))).toEqual({
      ok: true,
      text: "SMS sent. Email on its way.",
    });
    expect(describeResend(result({ sms: "duplicate" })).ok).toBe(true);
  });

  it("[CO-INV-031] nothing reaching the customer is not ok, and says why", () => {
    expect(describeResend(result({ sms: "no_balance" }))).toEqual({
      ok: false,
      text: "SMS not sent: no balance.",
    });
    expect(
      describeResend(result({ sms: "opted_out", email: "suppressed" })).ok,
    ).toBe(false);
    for (const status of [
      "invalid_number",
      "not_available",
      "blocked",
      "skipped",
    ] as const) {
      expect(describeResend(result({ sms: status })).text).toMatch(/^SMS /);
    }
  });

  it("[CO-INV-032] a skipped invoice gives the reason, or a general line for an unknown reason", () => {
    expect(
      describeResend(result({ skipped: "nothing_to_send_to" })).text,
    ).toMatch(/no phone number or email/);
    expect(describeResend(result({ skipped: "sale_missing" })).ok).toBe(false);
    expect(
      describeResend(result({ skipped: "return_updates_off" })).text,
    ).toMatch(/switched off/);
    expect(describeResend(result({ skipped: "other" })).text).toBe(
      "The invoice was not sent.",
    );
    expect(describeResend(result({ sms: "mystery" as never })).text).toBe(
      "SMS mystery.",
    );
  });
});
