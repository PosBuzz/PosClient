import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCategories, getProducts } from '@/lib/api';
import type { ProductPage } from '@/lib/contract';
import { listingHref, type ListingParams } from '@/lib/listing';
import { StoreApiError } from '@/lib/store-fetch';
import { categoryPath } from '@/lib/slug';
import { ProductGrid } from './ProductCard';
import { SortSelect } from './SortSelect';

export async function Listing({
  host,
  title,
  path,
  params,
  category,
  tag,
}: {
  host: string;
  title: string;
  path: string;
  params: ListingParams;
  category?: string;
  tag?: string;
}) {
  const tooShort = params.q.length === 1;
  const categories = await getCategories(host);
  let page: ProductPage = { items: [], next_cursor: null };
  if (!tooShort) {
    try {
      page = await getProducts(host, { category, tag, q: params.search, sort: params.sort, cursor: params.cursor });
    } catch (error) {
      // A page link that is stale or edited by hand: start from the first page
      if (error instanceof StoreApiError && error.status === 400 && params.cursor) {
        redirect(listingHref(path, { q: params.search, sort: params.sort }));
      }
      throw error;
    }
  }
  const chip = 'shrink-0 border px-3 py-2 text-sm card';
  return (
    <div className="wrap py-6">
      <h1 className="text-2xl font-bold">{params.search ? `Results for “${params.search}”` : title}</h1>

      {categories.length > 0 && (
        <nav aria-label="Categories" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
          <Link href="/products" className={`${chip} ${path === '/products' && !params.search ? 'border-brand bg-brand text-on-brand' : 'border-neutral-300'}`}>
            All
          </Link>
          {categories.map((item) => (
            <Link
              key={item.id}
              href={categoryPath(item.slug)}
              aria-current={item.slug === category ? 'page' : undefined}
              className={`${chip} ${item.slug === category ? 'border-brand bg-brand text-on-brand' : 'border-neutral-300'}`}
            >
              {item.name}
            </Link>
          ))}
        </nav>
      )}

      {tooShort ? (
        <p className="mt-8 text-neutral-600">Type at least 2 characters to search.</p>
      ) : (
        <>
          <div className="mt-4 flex justify-end">
            <SortSelect key={params.sort} path={path} q={params.search} sort={params.sort} />
          </div>
          {page.items.length ? (
            <ProductGrid products={page.items} eager={4} />
          ) : (
            <div className="py-16 text-center">
              <p className="text-neutral-600">{params.search ? 'No products match your search.' : 'No products here yet.'}</p>
              <Link href="/products" className="btn btn-outline mt-4">
                See all products
              </Link>
            </div>
          )}
        </>
      )}

      {(params.cursor || page.next_cursor) && (
        <nav aria-label="Pages" className="mt-8 flex justify-center gap-3">
          {params.cursor && (
            <Link className="btn btn-outline" href={listingHref(path, { q: params.search, sort: params.sort })}>
              First page
            </Link>
          )}
          {page.next_cursor && (
            <Link className="btn btn-primary" href={listingHref(path, { q: params.search, sort: params.sort, cursor: page.next_cursor })}>
              Next page
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
