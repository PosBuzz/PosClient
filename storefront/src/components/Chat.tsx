'use client';

import { usePathname } from 'next/navigation';
import { messengerLink, whatsappLink, type Site } from '@/lib/site';

/**
 * One floating button: WhatsApp when the shop has it, else Messenger. Not on the product page or checkout, where on a phone
 * it would sit on top of "Add to cart" and the order controls.
 */
export function ChatButton({ chat }: { chat: Site['chat'] }) {
  const pathname = usePathname();
  const href = chat.whatsapp ? whatsappLink(chat.whatsapp) : chat.messenger ? messengerLink(chat.messenger) : null;
  if (!href || pathname.startsWith('/products/') || pathname === '/checkout') return null;
  return (
    <a href={href} rel="noopener" aria-label="Chat with us" className="fixed right-4 bottom-4 z-10 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-on-brand shadow-lg sm:py-3">
      Chat
      <span className="hidden sm:inline"> with us</span>
    </a>
  );
}
