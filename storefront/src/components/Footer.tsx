import Link from 'next/link';
import { messengerLink, whatsappLink, type Site } from '@/lib/site';
import { CookieSettings } from './Tracking';

export function Footer({ site, cookies = false }: { site: Site; cookies?: boolean }) {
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
            {/* A whole page load: the tracking page's address names an order, so no analytics tag may carry over to it */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/track" className="link">
              Track your order
            </a>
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
          {cookies && (
            <li>
              <CookieSettings />
            </li>
          )}
        </ul>
      </div>
    </footer>
  );
}
