'use client';

import { useRouter } from 'next/navigation';
import { listingHref, SORTS, type Sort } from '@/lib/listing';

/** Changing the order starts again from the first page: a cursor belongs to one order */
export function SortSelect({ path, q, sort }: { path: string; q?: string; sort: Sort }) {
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-neutral-600">Sort</span>
      <select className="field w-auto text-sm" defaultValue={sort} onChange={(event) => router.push(listingHref(path, { q, sort: event.target.value as Sort }))}>
        {SORTS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
