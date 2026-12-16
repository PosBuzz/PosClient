import Link from 'next/link';
import type { Site } from '@/lib/site';
import { CartButton } from './CartButton';
import { MobileMenu } from './MobileMenu';

function SearchForm({ id }: { id: string }) {
  return (
    <form action="/products" role="search" className="flex w-full gap-2">
      <label htmlFor={id} className="sr-only">
        Search products
      </label>
      <input id={id} name="q" type="search" required minLength={2} maxLength={80} placeholder="Search products" className="field min-w-0 text-sm text-neutral-900" />
      <button type="submit" className="btn btn-outline shrink-0">
        Search
      </button>
    </form>
  );
}

export function Header({ site }: { site: Site }) {
  return (
    <header className="border-b border-neutral-200 bg-white">
      {site.announcement && <p className="bg-brand px-4 py-2 text-center text-xs font-medium text-on-brand">{site.announcement}</p>}
      <div className="wrap flex items-center gap-3 py-3">
        <MobileMenu links={site.menu} />
        <Link href="/" className="flex min-w-0 items-center gap-2 text-lg font-bold">
          {site.logo ? (
            // The shop's own picture; its name stays readable by screen readers through the alt text
            <img src={site.logo.src} alt={site.logo.alt} className="h-9 w-auto max-w-40 object-contain" />
          ) : (
            <span className="truncate">{site.name}</span>
          )}
        </Link>
        <nav aria-label="Main" className="ml-4 hidden flex-1 flex-wrap gap-x-5 gap-y-1 text-sm md:flex">
          {site.menu.map((item) =>
            item.href.startsWith('/') ? (
              <Link key={`${item.label}${item.href}`} href={item.href} className="hover:underline">
                {item.label}
              </Link>
            ) : (
              <a key={`${item.label}${item.href}`} href={item.href} rel="noopener" className="hover:underline">
                {item.label}
              </a>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          {site.showSearch && (
            <div className="hidden w-72 lg:block">
              <SearchForm id="search-wide" />
            </div>
          )}
          <CartButton />
        </div>
      </div>
      {site.showSearch && (
        <div className="wrap pb-3 lg:hidden">
          <SearchForm id="search-narrow" />
        </div>
      )}
    </header>
  );
}
