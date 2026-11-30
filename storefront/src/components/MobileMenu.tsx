'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import type { Link as MenuLink } from '@/lib/site';

export function MobileMenu({ links }: { links: MenuLink[] }) {
  const pathname = usePathname();
  // Open only for the page it was opened on, so following a link closes it
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  return (
    <div className="md:hidden">
      <button type="button" className="btn btn-outline px-3" aria-expanded={open} aria-controls="mobile-menu" onClick={() => setOpenOn(open ? null : pathname)}>
        <span aria-hidden>☰</span>
        <span className="sr-only">Menu</span>
      </button>
      {open && (
        <nav id="mobile-menu" aria-label="Menu" className="absolute inset-x-0 z-20 mt-3 border-y border-neutral-200 bg-white shadow-lg">
          <ul>
            {links.map((item) => (
              <li key={`${item.label}${item.href}`} className="border-b border-neutral-100">
                <Link href={item.href} className="block px-4 py-3" onClick={() => setOpenOn(null)}>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
