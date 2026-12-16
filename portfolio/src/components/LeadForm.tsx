"use client";

import { useState } from "react";
import { CheckCircle2, Phone } from "lucide-react";
import { HOURS, telHref } from "@/lib/constants";

const SHOP_TYPES = [
  "Grocery or supershop",
  "Pharmacy",
  "Apparel or footwear",
  "Electronics",
  "Restaurant or cafe",
  "Other",
];

export function LeadForm({ phone }: { phone: string }) {
  const [status, setStatus] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setStatus("sending");
    setError(null);

    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.get("name"),
          phone: form.get("phone"),
          industry: form.get("industry") || undefined,
          source_page: window.location.pathname,
          // Honeypot: hidden from people, filled in by bots.
          company_website: form.get("company_website"),
        }),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message || "Request failed");
      }
      setStatus("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "We could not send your request. Please call us instead.");
      setStatus("idle");
    }
  }

  if (status === "done") {
    return (
      <div className="card text-center" role="status">
        <CheckCircle2 className="mx-auto h-10 w-10 text-brand" aria-hidden="true" />
        <h3 className="h3 mt-3">Request received. Thank you.</h3>
        <p className="mt-2 text-muted">
          We will call you back soon. Need help right away? Call us on{" "}
          <a href={telHref(phone)} className="font-semibold text-ink underline" data-event="call-tap-confirmation">
            {phone}
          </a>
          .
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-4" noValidate={false}>
      <div>
        <label htmlFor="lead-name" className="mb-1 block text-base font-semibold">Your name</label>
        <input id="lead-name" name="name" type="text" required maxLength={120} autoComplete="name" className="field" />
      </div>
      <div>
        <label htmlFor="lead-phone" className="mb-1 block text-base font-semibold">Phone number</label>
        <input
          id="lead-phone"
          name="phone"
          type="tel"
          inputMode="tel"
          required
          maxLength={60}
          autoComplete="tel"
          placeholder="01XXX-XXXXXX"
          aria-describedby="lead-phone-help"
          className="field"
        />
        <p id="lead-phone-help" className="mt-1 text-sm text-muted">We use it only to call you back about PosBuzz.</p>
      </div>
      <div>
        <label htmlFor="lead-industry" className="mb-1 block text-base font-semibold">
          Shop type <span className="font-normal text-muted">(optional)</span>
        </label>
        <select id="lead-industry" name="industry" className="field" defaultValue="">
          <option value="">Choose one</option>
          {SHOP_TYPES.map((type) => (
            <option key={type} value={type}>{type}</option>
          ))}
        </select>
      </div>

      {/* Honeypot */}
      <div aria-hidden="true" className="absolute left-[-9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="lead-site">Website</label>
        <input id="lead-site" name="company_website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-base text-red-800">
          {error}{" "}
          <a href={telHref(phone)} className="font-semibold underline">Call {phone}</a>
        </p>
      )}

      <button type="submit" disabled={status === "sending"} className="btn btn-primary w-full disabled:opacity-60">
        {status === "sending" ? "Sending..." : "Request a demo"}
      </button>
      <p className="text-center text-sm text-muted">
        We will call you back soon. Need help right away?{" "}
        <a href={telHref(phone)} className="inline-flex items-center gap-1 font-semibold text-ink underline">
          <Phone className="h-3.5 w-3.5" aria-hidden="true" />
          Call {phone}
        </a>{" "}
        (open {HOURS}).
      </p>
    </form>
  );
}
