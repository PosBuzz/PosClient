import type { StockInfo } from '@/lib/contract';

const TONE = { IN_STOCK: 'text-green-700', FEW_LEFT: 'text-amber-700', OUT_OF_STOCK: 'text-red-700' } as const;

/** The server's words about stock, never a count of our own. `quiet` leaves out "In stock" on cards. */
export function StockLabel({ stock, quiet }: { stock: StockInfo; quiet?: boolean }) {
  if (quiet && stock.status === 'IN_STOCK') return null;
  return <p className={`mt-1 text-xs font-medium ${TONE[stock.status]}`}>{stock.label}</p>;
}
