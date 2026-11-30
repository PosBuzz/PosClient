import type { CSSProperties, ReactNode } from 'react';
import { CartProvider } from '@/components/CartProvider';
import { ChatButton } from '@/components/Chat';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { getShop } from '@/lib/request';

export async function generateViewport() {
  const { site } = await getShop();
  return { width: 'device-width', initialScale: 1, themeColor: site.theme.primary };
}

export default async function ShopLayout({ children }: { children: ReactNode }) {
  const { site } = await getShop();
  const theme = {
    '--brand': site.theme.primary,
    '--on-brand': site.theme.onPrimary,
    '--accent': site.theme.accent,
    '--on-accent': site.theme.onAccent,
  } as CSSProperties;
  return (
    <div className="shop flex min-h-screen flex-col" style={theme} data-preset={site.theme.preset} data-font={site.theme.font}>
      <CartProvider>
        <a href="#content" className="sr-only focus:not-sr-only focus:p-3">
          Skip to content
        </a>
        <Header site={site} />
        <main id="content" className="flex-1">
          {children}
        </main>
        <Footer site={site} />
        <ChatButton chat={site.chat} />
      </CartProvider>
    </div>
  );
}
