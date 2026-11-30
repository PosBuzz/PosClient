import Link from 'next/link';
import { messengerLink, whatsappLink, type Site } from '@/lib/site';

export function Footer({ site }: { site: Site }) {
  const { whatsapp, messenger } = site.chat;
  return (
    <footer className="mt-12 border-t border-neutral-200 bg-neutral-50 pb-20">
      <div className="wrap flex flex-col gap-4 py-8 text-sm md:flex-row md:justify-between">
        <div className="max-w-md">
          <p className="font-semibold">{site.name}</p>
          {site.footer.text && <p className="mt-1 whitespace-pre-line text-neutral-600">{site.footer.text}</p>}
        </div>
        <ul className="flex flex-col gap-2">
          <li>
            <Link href="/track" className="link">
              Track your order
            </Link>
          </li>
          {site.footer.links.map((item) => (
            <li key={`${item.label}${item.href}`}>
              {item.href.startsWith('/') ? (
                <Link href={item.href} className="link">
                  {item.label}
                </Link>
              ) : (
                <a href={item.href} className="link" rel="noopener">
                  {item.label}
                </a>
              )}
            </li>
          ))}
          {whatsapp && (
            <li>
              <a href={whatsappLink(whatsapp)} className="link" rel="noopener">
                WhatsApp
              </a>
            </li>
          )}
          {messenger && (
            <li>
              <a href={messengerLink(messenger)} className="link" rel="noopener">
                Messenger
              </a>
            </li>
          )}
        </ul>
      </div>
    </footer>
  );
}
