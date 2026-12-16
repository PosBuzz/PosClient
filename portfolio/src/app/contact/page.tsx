import type { Metadata } from "next";
import { Mail, MapPin, Phone } from "lucide-react";
import { getPortfolioContent } from "@/lib/api";
import { HOURS, telHref } from "@/lib/constants";
import { LeadForm } from "@/components/LeadForm";

export const metadata: Metadata = {
  title: "Contact",
  description: "Call PosBuzz or leave your number for a callback and a demo.",
  alternates: { canonical: "/contact" },
};

export default async function ContactPage() {
  const { site } = await getPortfolioContent();

  return (
    <section className="section">
      <div className="container-page grid items-start gap-10 md:grid-cols-2">
        <div>
          <p className="eyebrow">Contact</p>
          <h1 className="h1 mt-3">Talk to us</h1>
          <p className="mt-4 max-w-md text-lg text-muted">
            The quickest way is to call. We will show you PosBuzz on a demo shop.
          </p>
          <ul className="mt-8 space-y-5 text-lg">
            <li className="flex items-start gap-3">
              <Phone className="mt-1 h-5 w-5 shrink-0 text-brand" aria-hidden="true" />
              <span>
                <a href={telHref(site.phone)} className="text-2xl font-bold text-brand underline" data-event="call-tap-contact">
                  {site.phone}
                </a>
                <br />
                <span className="text-base text-muted">Open {HOURS}</span>
              </span>
            </li>
            <li className="flex items-start gap-3">
              <Mail className="mt-1 h-5 w-5 shrink-0 text-brand" aria-hidden="true" />
              <a href={`mailto:${site.contactEmail}`} className="underline">{site.contactEmail}</a>
            </li>
            {site.address && (
              <li className="flex items-start gap-3">
                <MapPin className="mt-1 h-5 w-5 shrink-0 text-brand" aria-hidden="true" />
                <span>{site.address}</span>
              </li>
            )}
          </ul>
        </div>
        <div id="request" className="scroll-mt-24">
          <h2 className="h3 mb-4">Or ask us to call you</h2>
          <LeadForm phone={site.phone} />
        </div>
      </div>
    </section>
  );
}
