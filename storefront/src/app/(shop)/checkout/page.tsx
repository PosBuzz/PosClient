import type { Metadata } from 'next';
import { CheckoutView } from '@/components/CheckoutView';
import { env } from '@/lib/env';
import { getShop } from '@/lib/request';
import { pageMetadata } from '@/lib/seo';
import { messengerLink, whatsappLink } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata(await getShop(), { title: 'Checkout', path: '/checkout', noindex: true }, env().noindex);
}

export default async function Checkout() {
  const { site, config } = await getShop();
  const { whatsapp, messenger } = site.chat;
  return (
    <div className="wrap py-6">
      <h1 className="text-2xl font-bold">Checkout</h1>
      <CheckoutView
        delivery={config.delivery}
        paymentInstructions={config.payment_methods.find((method) => method.method === 'COD')?.instructions ?? null}
        ordersEnabled={env().ordersEnabled}
        contacts={[
          ...(whatsapp ? [{ label: 'WhatsApp', href: whatsappLink(whatsapp) }] : []),
          ...(messenger ? [{ label: 'Messenger', href: messengerLink(messenger) }] : []),
        ]}
      />
    </div>
  );
}
