"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Menu, Phone, X } from "lucide-react";
import { HOURS, telHref } from "@/lib/constants";

const LINKS = [
  { name: "Features", href: "/features" },
  { name: "Solutions", href: "/solutions" },
  { name: "Hardware", href: "/hardware" },
];

export function Navbar({ phone }: { phone: string }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-white/95 backdrop-blur">
      <div className="container-page flex h-16 items-center justify-between gap-4">
        <Link href="/" className="flex items-center gap-2.5" aria-label="PosBuzz home">
          <Image src="/posbuzz-wordmark.png" alt="PosBuzz" width={676} height={154} priority className="h-8 w-auto" />
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={pathname === link.href ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-base font-medium hover:bg-surface-alt ${
                pathname === link.href ? "text-brand" : "text-muted"
              }`}
            >
              {link.name}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-3 md:flex">
          <Link href="/contact#request" className="btn btn-secondary">
            Request a demo
          </Link>
          <a href={telHref(phone)} className="btn btn-primary" data-event="call-tap-header">
            <Phone className="h-4 w-4" aria-hidden="true" />
            Call {phone}
          </a>
        </div>

        <button
          type="button"
          className="rounded-lg p-2 text-ink md:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="mobile-menu"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
        </button>
      </div>

      {open && (
        <div id="mobile-menu" className="border-t border-line bg-white md:hidden">
          <nav aria-label="Mobile" className="container-page flex flex-col gap-1 py-4">
            {LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-3 text-lg font-medium text-ink hover:bg-surface-alt"
              >
                {link.name}
              </Link>
            ))}
            <Link
              href="/contact#request"
              onClick={() => setOpen(false)}
              className="rounded-lg px-3 py-3 text-lg font-medium text-ink hover:bg-surface-alt"
            >
              Request a demo
            </Link>
            <a href={telHref(phone)} className="btn btn-primary mt-2" data-event="call-tap-menu">
              <Phone className="h-4 w-4" aria-hidden="true" />
              Call {phone}
            </a>
            <p className="px-3 pt-2 text-sm text-muted">Open {HOURS}</p>
          </nav>
        </div>
      )}
    </header>
  );
}
