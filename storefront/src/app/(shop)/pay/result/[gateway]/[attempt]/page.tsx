import type { Metadata } from 'next';
import Link from 'next/link';
import { PayNow } from '@/components/PayNow';
import { PurchaseEvent } from '@/components/Tracking';
import { PAYMENT_GATEWAYS, type PaymentGateway, type PaymentResult } from '@/lib/contract';
import { env } from '@/lib/env';
import { formatMoney } from '@/lib/money';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';
import { returnParams } from '@/lib/requests';
import { storeFetch } from '@/lib/store-fetch';

export const dynamic = 'force-dynamic';

type Search = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  return { ...pageMetadata(await getShop(), { title: 'Payment', path: '/pay', noindex: true }, env().noindex), referrer: 'no-referrer' };
}

export default async function PayResult({ params, searchParams }: { params: Promise<{ gateway: string; attempt: string }>; searchParams: Search }) {
  const shop = await getShop();
  const { gateway, attempt } = await params;
  const query = await searchParams;
  const source = Object.fromEntries(Object.entries(query).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  let result: PaymentResult | null = null;
  let notice = '';
  if ((PAYMENT_GATEWAYS as readonly string[]).includes(gateway)) {
    try {
      const answer = await storeFetch(shop.host, '/payments/return', { method: 'POST', body: { gateway, attempt, params: returnParams(source) } });
      if (answer.status === 200) result = answer.body as PaymentResult;
      else notice = 'We could not find that payment.';
    } catch {
      notice = 'We could not check the payment right now. Please refresh in a moment.';
    }
  } else {
    notice = 'We could not find that payment.';
  }
  return (
    <div className="wrap max-w-xl py-10 text-center" role="status">
      {!result && <p className="font-medium">{notice}</p>}
      {result?.status === 'PAID' && (
        <>
          <h1 className="text-2xl font-bold">Payment received</h1>
          <p className="mt-3">
            Order <strong>{result.order_number}</strong> is paid: {formatMoney(result.total)}. The shop will confirm it soon.
          </p>
          {/* A whole page load: no analytics tag carries over to the tracking page */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/track" className="btn btn-primary mt-6">
            Track this order
          </a>
          <PurchaseEvent eventId={result.purchase_event_id} orderNumber={result.order_number} value={Number(result.total)} />
        </>
      )}
      {result?.status === 'PENDING' && (
        <>
          <h1 className="text-2xl font-bold">We are checking your payment</h1>
          <p className="mt-3">{result.message}</p>
          <p className="mt-1 text-sm">
            Order <strong>{result.order_number}</strong>
          </p>
          <Link href={`/pay/result/${gateway}/${attempt}`} className="btn btn-primary mt-6">
            Check again
          </Link>
          {!result.pay_again_blocked && (
            <p className="mt-4 text-sm">
              Did the payment page close or show an error before you paid?{' '}
              {/* A whole page load: no analytics tag carries over to the tracking page */}
              <a href={`/track?order=${encodeURIComponent(result.order_number)}`} className="link">
                Open your order to pay again
              </a>
            </p>
          )}
        </>
      )}
      {result && (result.status === 'FAILED' || result.status === 'CANCELLED') && (
        <>
          <h1 className="text-2xl font-bold">{result.status === 'CANCELLED' ? 'Payment Cancelled' : 'Payment Failed'}</h1>
          <p className="mt-3">{result.message}</p>
          <p className="mt-1 text-sm">
            Your order <strong>{result.order_number}</strong> is still placed. {result.can_retry ? 'You can try paying again.' : ''}
          </p>
          {result.pay_again_blocked && <p className="mt-3 text-sm">We are checking an earlier payment of this order. Please do not pay again yet.</p>}
          {result.can_retry && <PayNow order={result.order_number} phone="" gateway={gateway as PaymentGateway} />}
        </>
      )}
    </div>
  );
}
