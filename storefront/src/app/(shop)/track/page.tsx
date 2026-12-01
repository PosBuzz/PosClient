import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { PayNow } from '@/components/PayNow';
import { TrackView } from '@/components/TrackView';
import { clientIp } from '@/lib/client-ip';
import { env } from '@/lib/env';
import { getShop } from '@/lib/request';
import { normalizePhone } from '@/lib/requests';
import { pageMetadata } from '@/lib/seo';
import { trackOrder } from '@/lib/track';

export const dynamic = 'force-dynamic';

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

export async function generateMetadata(): Promise<Metadata> {
  // An order number and phone may be in the address: nothing is indexed and the address is not passed on to other sites
  return { ...pageMetadata(await getShop(), { title: 'Track your order', path: '/track', noindex: true }, env().noindex), referrer: 'no-referrer' };
}

export default async function Track({ searchParams }: { searchParams: Search }) {
  const shop = await getShop();
  const query = await searchParams;
  const order = one(query.order).slice(0, 20);
  const phone = one(query.phone).slice(0, 20);
  const result = order || phone ? await trackOrder(shop.host, order, phone, clientIp(await headers(), env().clientIpHeader)) : null;
  const label = 'block text-sm font-medium';
  const gateways = result?.kind === 'found' && result.order.can_pay_online ? shop.config.payment_methods.flatMap((m) => (m.method === 'ONLINE' ? [m] : [])) : [];
  return (
    <div className="wrap max-w-xl py-6">
      <h1 className="text-2xl font-bold">Track your order</h1>
      <p className="mt-1 text-sm text-neutral-600">Enter the order number from your confirmation and the mobile number you ordered with.</p>
      <form method="get" action="/track" className="mt-4 space-y-4" aria-label="Find your order">
        <label className={label}>
          Order number
          <input name="order" defaultValue={order} required maxLength={20} placeholder="W-1001" autoComplete="off" className="field mt-1" />
        </label>
        <label className={label}>
          Mobile number
          <input name="phone" type="tel" defaultValue={phone} required maxLength={20} placeholder="01XXXXXXXXX" inputMode="tel" autoComplete="tel" className="field mt-1" />
        </label>
        <button type="submit" className="btn btn-primary w-full">
          Find my order
        </button>
      </form>
      {result?.kind === 'refused' && (
        <p role="alert" className="mt-4 text-sm font-medium text-red-700">
          {result.message}
        </p>
      )}
      {result?.kind === 'found' && <TrackView order={result.order} />}
      {result?.kind === 'found' && result.order.payment_checking && (
        <p className="mt-6 rounded border border-amber-300 bg-amber-50 p-3 text-sm" role="status">
          We are checking your payment. Please do not pay again yet. If money left your account and this does not change, contact the shop.
        </p>
      )}
      {result?.kind === 'found' && gateways.length > 0 && (
        <section className="mt-6" aria-label="Pay for this order">
          <h2 className="font-semibold">Pay for this order</h2>
          <p className="mt-1 text-sm">Did the payment page close or show an error? You can pay again here. If money already left your account, do not pay again: contact the shop.</p>
          {gateways.map((m) => (
            <PayNow key={m.gateway} order={result.order.order_number} phone={normalizePhone(phone) ?? ''} gateway={m.gateway} label={gateways.length > 1 ? `Pay with ${m.label}` : undefined} />
          ))}
        </section>
      )}
    </div>
  );
}
