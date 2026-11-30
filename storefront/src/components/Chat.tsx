import { messengerLink, whatsappLink, type Site } from '@/lib/site';

/** One floating button: WhatsApp when the shop has it, else Messenger */
export function ChatButton({ chat }: { chat: Site['chat'] }) {
  const href = chat.whatsapp ? whatsappLink(chat.whatsapp) : chat.messenger ? messengerLink(chat.messenger) : null;
  if (!href) return null;
  return (
    <a href={href} rel="noopener" className="fixed right-4 bottom-4 z-10 rounded-full bg-brand px-4 py-3 text-sm font-semibold text-on-brand shadow-lg">
      Chat with us
    </a>
  );
}
