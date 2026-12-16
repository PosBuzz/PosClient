import Link from "next/link";
import Image from "next/image";
import { Mail, MapPin, Phone } from "lucide-react";
import { HOURS, SiteConfig, telHref } from "@/lib/constants";

export function Footer({ site }: { site: SiteConfig }) {
  return (
    <footer className="border-t border-line bg-surface-alt pb-24 md:pb-0">
      <div className="container-page grid gap-10 py-12 md:grid-cols-3">
        <div>
          <Image src="/posbuzz-wordmark.png" alt={site.name} width={676} height={154} className="h-7 w-auto" />
          <p className="mt-3 max-w-xs text-base text-muted">
            POS software for shops: sell, track stock and manage dues.
          </p>
        </div>

        <nav aria-label="Footer">
          <h2 className="text-base font-bold">Explore</h2>
          <ul className="mt-3 space-y-2 text-base text-muted">
            <li><Link href="/features" className="hover:text-ink">Features</Link></li>
            <li><Link href="/solutions" className="hover:text-ink">Solutions</Link></li>
            <li><Link href="/hardware" className="hover:text-ink">Hardware</Link></li>
            <li><Link href="/about" className="hover:text-ink">About</Link></li>
            <li><Link href="/contact" className="hover:text-ink">Contact</Link></li>
          </ul>
        </nav>

        <div>
          <h2 className="text-base font-bold">Contact</h2>
          <ul className="mt-3 space-y-3 text-base text-muted">
            <li className="flex items-start gap-2">
              <Phone className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                <a href={telHref(site.phone)} className="font-semibold text-ink underline" data-event="call-tap-footer">
                  {site.phone}
                </a>
                <br />
                Open {HOURS}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <Mail className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
              <a href={`mailto:${site.contactEmail}`} className="underline">{site.contactEmail}</a>
            </li>
            {site.address && (
              <li className="flex items-start gap-2">
                <MapPin className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{site.address}</span>
              </li>
            )}
          </ul>
        </div>
      </div>
      <div className="border-t border-line py-5 text-center text-sm text-muted">
        &copy; {new Date().getFullYear()} {site.author}
      </div>
    </footer>
  );
}
