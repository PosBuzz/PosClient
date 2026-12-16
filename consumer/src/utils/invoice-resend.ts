import type { InvoiceResendResult } from "../types/sms.types";

const SKIPPED: Record<string, string> = {
  sale_missing: "This sale could not be found.",
  nothing_to_send_to:
    "The customer has no phone number or email address on this sale, or your plan does not include that channel.",
  return_updates_off: "Updated invoices after returns are switched off.",
};

const CHANNEL: Record<string, string> = {
  queued: "on its way",
  sent: "sent",
  duplicate: "already sent",
  no_balance: "not sent: no balance",
  opted_out: "not sent: the customer opted out",
  invalid_number: "not sent: the phone number is not a Bangladeshi mobile",
  not_available: "not sent: sending is not set up for your shop yet",
  blocked: "not sent: sending is paused",
  suppressed: "not sent: that email address is blocked",
  skipped: "skipped",
};

/** What a shop reads after pressing "Resend invoice"; `ok` is false when nothing reached the customer. */
export function describeResend(result: InvoiceResendResult): {
  ok: boolean;
  text: string;
} {
  if (result.skipped) {
    return {
      ok: false,
      text: SKIPPED[result.skipped] ?? "The invoice was not sent.",
    };
  }
  const parts: string[] = [];
  if (result.sms) parts.push(`SMS ${CHANNEL[result.sms] ?? result.sms}`);
  if (result.email)
    {parts.push(`Email ${CHANNEL[result.email] ?? result.email}`);}
  const good = [result.sms, result.email].some(
    (value) => value === "queued" || value === "sent" || value === "duplicate",
  );
  return { ok: good, text: parts.join(". ") + "." };
}
