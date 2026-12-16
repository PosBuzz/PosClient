// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToReadableStream } from 'react-dom/server.edge';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TagPage from '@/app/(shop)/tags/[slug]/page';
import { ChatButton } from '@/components/Chat';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { HomeSections } from '@/components/Sections';
import { CartProvider } from '@/components/CartProvider';
import { responseCache } from '@/lib/api';
import type { Shop } from '@/lib/request';
import { buildSite } from '@/lib/site';
import { apiPath, config, fakeFetch, image, json, product, publicShop, resolved, type Call } from './fixtures';

let pathname = '/';
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'demo.localhost' }) }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push: () => {} }), notFound: () => undefined, redirect: () => {}, permanentRedirect: () => {} }));

const sections = [
  { id: 'h', type: 'hero', settings: { title: 'Eid is here', media_id: 1, button_label: 'See it', button_href: '/tags/eid' } },
  { id: 'c', type: 'categories', settings: {} },
  { id: 'p', type: 'products', settings: { title: 'Picked', category: 'panjabi', limit: 4 } },
  { id: 'b', type: 'banner', settings: { title: 'Banner words', href: 'https://example.com/x' } },
  { id: 't', type: 'text', settings: { title: 'Notice', body: '<b>plain</b>' } },
  { id: 'off', type: 'text', enabled: false, settings: { title: 'Hidden words' } },
];
const siteFor = (data: unknown) => buildSite(resolved({ published_version: { id: 1, published_at: null, data, media: { 1: image(1) } } }), config);
const shopWith = (data: unknown): Shop => ({ ...publicShop, host: 'demo.localhost', origin: 'http://demo.localhost', config, site: siteFor(data) });

const category = { id: 1, slug: 'panjabi', name: 'Panjabi', cover: null, product_count: 1, position: 0 };
let calls: Call[];
beforeEach(() => {
  pathname = '/';
  responseCache.clear();
  calls = fakeFetch((call) => {
    const path = apiPath(call);
    if (path.startsWith('/resolve')) return json(200, resolved());
    if (path === '/config') return json(200, config);
    if (path === '/categories' || path === '/tags') return json(200, [category]);
    return json(200, { items: [product], next_cursor: null });
  });
});

async function serverHtml(element: React.ReactElement) {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  const container = document.createElement('div');
  container.innerHTML = await new Response(stream).text();
  return container;
}

describe('home page', () => {
  it('[SF-HOME-001] renders the enabled sections in order, text as text', async () => {
    const page = await serverHtml(<HomeSections shop={shopWith({ home: { sections } })} />);
    const text = page.textContent!;
    const order = ['Eid is here', 'Shop by category', 'Picked', 'Banner words', 'Notice'].map((words) => text.indexOf(words));
    expect(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1]))).toBe(true);
    expect(text).not.toContain('Hidden words');
    expect(page.querySelector('h1')!.textContent).toBe('Eid is here');
    expect(page.querySelector('a[href="/tags/eid"]')!.textContent).toBe('See it');
    expect(page.querySelector('a[href="https://example.com/x"]')).toBeTruthy();
    expect(page.querySelector('b')).toBeNull();
    expect(text).toContain('<b>plain</b>');
    expect(calls.map(apiPath)).toContain('/products?category=panjabi&limit=4');
  });
  it('[SF-HOME-002] with nothing published shows the shop name, categories and newest products', async () => {
    const page = await serverHtml(<HomeSections shop={shopWith({})} />);
    expect(page.querySelector('h1')!.textContent).toBe('Demo Shop');
    expect(page.textContent).toContain('Shop by category');
    expect(page.textContent).toContain('New arrivals');
    expect(calls.map(apiPath)).toContain('/products?limit=12');
  });
  it('[SF-HOME-003] a page that does not start with a hero still has one main heading', async () => {
    const page = await serverHtml(<HomeSections shop={shopWith({ home: { sections: [sections[4]] } })} />);
    expect([...page.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Demo Shop']);
  });
  it('[SF-HOME-004] a tag page lists its tag', async () => {
    const element = await TagPage({ params: Promise.resolve({ slug: 'panjabi' }), searchParams: Promise.resolve({ sort: 'price_asc' }) });
    expect(element.props).toMatchObject({ tag: 'panjabi', path: '/tags/panjabi', params: { sort: 'price_asc' } });
  });
});

describe('header, footer and chat', () => {
  const data = {
    header: { announcement: 'Free delivery', show_search: true },
    menu: [{ label: 'Shop', href: '/products' }, { label: 'Blog', href: 'https://example.com/blog' }],
    footer: { text: 'Dhanmondi', links: [{ label: 'About us', href: '/about' }, { label: 'Facebook', href: 'https://facebook.com/x' }] },
    chat: { whatsapp: '+8801700000000', messenger_page: 'demo' },
  };
  it('[SF-HEAD-001] shows the menu, announcement, search and cart; the phone menu opens and closes', async () => {
    render(
      <CartProvider>
        <Header site={siteFor(data)} />
      </CartProvider>,
    );
    expect(screen.getByText('Free delivery')).toBeTruthy();
    expect(screen.getAllByRole('search')[0].getAttribute('action')).toBe('/products');
    expect(screen.getByRole('button', { name: /Cart/ })).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Menu' })).getByRole('link', { name: 'Shop' }));
    expect(screen.queryByRole('navigation', { name: 'Menu' })).toBeNull();
  });
  it('[SF-HEAD-002] hides search when the shop switched it off', () => {
    render(
      <CartProvider>
        <Header site={siteFor({ header: { show_search: false } })} />
      </CartProvider>,
    );
    expect(screen.queryByRole('search')).toBeNull();
  });
  it('[SF-HEAD-003] the footer carries the shop\'s links and chat', () => {
    render(<Footer site={siteFor(data)} />);
    expect(screen.getByRole('link', { name: 'Facebook' }).getAttribute('href')).toBe('https://facebook.com/x');
    expect(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')).toBe('https://wa.me/8801700000000');
    expect(screen.getByRole('link', { name: 'Messenger' }).getAttribute('href')).toBe('https://m.me/demo');
  });
  it('[SF-HEAD-004] the floating chat stays off the product page and checkout', () => {
    const chat = siteFor(data).chat;
    const shown = (path: string) => {
      pathname = path;
      const view = render(<ChatButton chat={chat} />);
      const found = view.queryByRole('link', { name: 'Chat with us' }) !== null;
      view.unmount();
      return found;
    };
    expect([shown('/'), shown('/products'), shown('/products/x'), shown('/checkout')]).toEqual([true, true, false, false]);
    expect(render(<ChatButton chat={{ whatsapp: null, messenger: null }} />).container.innerHTML).toBe('');
  });
});

describe('the home page of a preview and of a local business', () => {
  it('[SF-HOME-005] describes the shop as a LocalBusiness only when the owner agreed and there is an address', async () => {
    const business = { phone: '01712345678', address: '12 Mirpur Road, Dhaka' };
    const data = async (shop: Shop) => {
      const page = await serverHtml(<HomeSections shop={shop} />);
      return [...page.querySelectorAll('script[type="application/ld+json"]')].map((node) => JSON.parse(node.textContent!));
    };
    const agreed = { ...shopWith({}), localBusiness: true, config: { ...config, business } };
    expect(await data(agreed)).toEqual([
      { '@context': 'https://schema.org', '@type': 'LocalBusiness', name: 'Demo Shop', url: 'http://demo.localhost/', address: business.address, telephone: business.phone },
    ]);
    expect(await data({ ...agreed, localBusiness: false })).toEqual([]);
    expect(await data({ ...agreed, config: { ...config, business: { phone: '1', address: ' ' } } })).toEqual([]);
    expect(await data({ ...agreed, config: { ...config, business: null } })).toEqual([]);
  });
  it('[SF-HOME-006] a preview of a shop that is not live shows its words without asking the closed catalogue', async () => {
    const page = await serverHtml(<HomeSections shop={{ ...shopWith({ home: { sections } }), preview: true, catalogOpen: false }} />);
    expect(page.textContent).toContain('Eid is here');
    expect(page.textContent).toContain('Products show here after the shop is published.');
    expect(page.textContent).toContain('Categories show here after the shop is published.');
    expect(calls.filter((call) => /\/(categories|products)/.test(apiPath(call)))).toEqual([]);
  });
});
