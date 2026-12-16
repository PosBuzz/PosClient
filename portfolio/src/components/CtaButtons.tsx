import Link from "next/link";
import { Phone } from "lucide-react";
import { HOURS, telHref } from "@/lib/constants";

export function CtaButtons({ phone, place }: { phone: string; place: string }) {
  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <a href={telHref(phone)} className="btn btn-primary" data-event={`call-tap-${place}`}>
          <Phone className="h-4 w-4" aria-hidden="true" />
          Call us
        </a>
        <Link href="/contact#request" className="btn btn-secondary">
          Request a demo
        </Link>
      </div>
      <p className="mt-3 text-base text-muted">
        <a href={telHref(phone)} className="font-semibold text-ink underline">{phone}</a>
        {" "}· Open {HOURS}
      </p>
    </div>
  );
}
