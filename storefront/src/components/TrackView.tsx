import type { TrackResponse } from '@/lib/contract';
import { formatMoney, isZero } from '@/lib/money';
import { ShopImage } from './ShopImage';

const STEPS: Array<{ status: TrackResponse['status']; label: string }> = [
  { status: 'PLACED', label: 'Received' },
  { status: 'CONFIRMED', label: 'Confirmed' },
  { status: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { status: 'DELIVERED', label: 'Delivered' },
];

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' });

/** What the customer may see of a web order: progress, items, totals and where it goes (area only). */
export function TrackView({ order }: { order: TrackResponse }) {
  const cancelled = order.status === 'CANCELLED';
  const reached = STEPS.findIndex((step) => step.status === order.status);
  return (
    <section className="mt-6 space-y-6" aria-label={`Order ${order.order_number}`}>
      <div>
        <h2 className="text-xl font-bold">Order {order.order_number}</h2>
        <p className="mt-1 text-sm text-neutral-600">Placed {when(order.placed_at)}</p>
        <p className={`mt-3 inline-block rounded-full px-3 py-1 text-sm font-semibold ${cancelled ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`} role="status">
          {order.status_label}
        </p>
      </div>

      {!cancelled && (
        <ol className="grid grid-cols-4 gap-2 text-center text-xs" aria-label="Progress">
          {STEPS.map((step, index) => (
            <li key={step.status} aria-current={index === reached ? 'step' : undefined} className={index <= reached ? 'font-semibold' : 'text-neutral-500'}>
              <span className={`mx-auto mb-1 block h-2 rounded-full ${index <= reached ? 'bg-brand' : 'bg-neutral-300'}`} />
              {step.label}
            </li>
          ))}
        </ol>
      )}

      <ul className="divide-y divide-neutral-200 border-y border-neutral-200">
        {order.lines.map((line, index) => (
          <li key={`${line.product_name}-${line.variant_name}-${index}`} className="flex gap-3 py-3">
            <div className="h-16 w-16 shrink-0 overflow-hidden rounded bg-neutral-100">
              <ShopImage image={line.image} alt={line.product_name} sizes="64px" />
            </div>
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium">{line.product_name}</p>
              {line.variant_name && line.variant_name !== line.product_name && <p className="text-neutral-600">{line.variant_name}</p>}
              <p className="text-neutral-600">
                {line.qty} × {formatMoney(line.unit_price)}
              </p>
            </div>
            <p className="shrink-0 text-sm font-medium">{formatMoney(line.line_total)}</p>
          </li>
        ))}
      </ul>

      <dl className="space-y-1 text-sm">
        <Row label="Subtotal" value={formatMoney(order.subtotal)} />
        {!isZero(order.discount) && <Row label="Discount" value={`−${formatMoney(order.discount)}`} />}
        <Row label="Delivery" value={isZero(order.delivery) ? 'Free' : formatMoney(order.delivery)} />
        <div className="flex justify-between border-t border-neutral-200 pt-2 text-base font-bold">
          <dt>Total</dt>
          <dd>{formatMoney(order.total)}</dd>
        </div>
      </dl>
      <p className="text-sm">{order.payment_label}</p>
      {order.address_summary && <p className="text-sm text-neutral-600">Delivering to: {order.address_summary}</p>}

      <ol className="space-y-1 text-sm" aria-label="History">
        {order.timeline.map((entry) => (
          <li key={`${entry.status}-${entry.at}`} className="flex justify-between gap-3">
            <span>{entry.label}</span>
            <span className="text-neutral-600">{when(entry.at)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-3">
    <dt>{label}</dt>
    <dd className="shrink-0">{value}</dd>
  </div>
);
