import Link from "next/link";
import { Phone } from "lucide-react";
import { telHref } from "@/lib/constants";

/** Phone-only bottom bar: the two ways to reach us stay one tap away. */
export function StickyCta({ phone }: { phone: string }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white p-3 shadow-[0_-4px_12px_rgba(15,23,42,0.08)] md:hidden">
      <div className="mx-auto flex max-w-md gap-3">
        <a href={telHref(phone)} className="btn btn-primary flex-1" data-event="call-tap-sticky">
          <Phone className="h-4 w-4" aria-hidden="true" />
          Call us
        </a>
        <Link href="/contact#request" className="btn btn-secondary flex-1">
          Request a demo
        </Link>
      </div>
    </div>
  );
}
