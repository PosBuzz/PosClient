import type { Image, Resolved, StoreConfig } from './contract';

/**
 * The published site content (`resolve`'s `published_version.data`, backend `storefront-schema.ts`) turned into what pages
 * render. The backend validates the envelope but not the settings inside a section, and no screen writes them yet, so every
 * value is read defensively: anything missing or of the wrong kind is left out.
 */
export type SectionType = 'hero' | 'products' | 'categories' | 'banner' | 'text' | 'image_text';

export interface Section {
  id: string;
  type: SectionType;
  title: string;
  subtitle: string;
  body: string;
  image: Image | null;
  href: string | null;
  buttonLabel: string;
  category: string;
  tag: string;
  limit: number;
}

export interface Link { label: string; href: string }

export interface Site {
  name: string;
  tagline: string;
  logo: { src: string; alt: string } | null;
  theme: { primary: string; accent: string; onPrimary: string; onAccent: string; font: 'sans' | 'serif' | 'bangla'; preset: 'classic' | 'modern' | 'minimal' };
  announcement: string;
  showSearch: boolean;
  menu: Link[];
  sections: Section[];
  about: { title: string; body: string };
  footer: { text: string; links: Link[] };
  chat: { whatsapp: string | null; messenger: string | null };
  seo: { title: string; description: string; image: Image | null };
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Links are a path on this site or http(s); anything else (`javascript:`, `//other`) is dropped */
export function safeHref(value: unknown): string | null {
  const href = text(value);
  if (/^https?:\/\/[^\s]+$/i.test(href)) return href;
  return /^\/(?![/\\])[^\s]*$/.test(href) ? href : null;
}

const links = (value: unknown): Link[] =>
  list(value).flatMap((item) => {
    const label = text(object(item).label);
    const href = safeHref(object(item).href);
    return label && href ? [{ label, href }] : [];
  });

const SECTION_TYPES: SectionType[] = ['hero', 'products', 'categories', 'banner', 'text', 'image_text'];
export const DEFAULT_PRIMARY = '#111827';
export const DEFAULT_ACCENT = '#2563eb';

const color = (value: unknown, fallback: string) => (/^#[0-9a-fA-F]{6}$/.test(text(value)) ? text(value) : fallback);

/** Black or white, whichever reads better on the colour (WCAG relative luminance) */
export function textOn(hex: string): '#ffffff' | '#111111' {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.22 ? '#111111' : '#ffffff';
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

export function buildSite(resolved: Resolved, config: StoreConfig): Site {
  const version = resolved.published_version;
  const data = object(version?.data);
  const media = version?.media ?? {};
  const image = (id: unknown): Image | null => (typeof id === 'number' ? (media[String(id)] ?? null) : null);

  const site = object(data.site);
  const theme = object(data.theme);
  const header = object(data.header);
  const about = object(data.about);
  const footer = object(data.footer);
  const chat = object(data.chat);
  const seo = object(data.seo);

  const name = text(site.name) || config.shop_name;
  const siteLogo = image(site.logo_media_id);
  const companyLogo = safeHref(config.logo);
  const primary = color(theme.primary_color, DEFAULT_PRIMARY);
  const accent = color(theme.accent_color, DEFAULT_ACCENT);
  const whatsapp = text(chat.whatsapp).replace(/\D/g, '');
  const messenger = text(chat.messenger_page)
    .replace(/^https?:\/\/(www\.)?(m\.me|facebook\.com|fb\.com)\//i, '')
    .replace(/\/+$/, '');
  const menu = links(data.menu);

  const sections = list(object(data.home).sections).flatMap((raw, index): Section[] => {
    const entry = object(raw);
    const type = entry.type as SectionType;
    if (!SECTION_TYPES.includes(type) || entry.enabled === false) return [];
    const settings = object(entry.settings);
    const limit = Number(settings.limit);
    return [
      {
        id: text(entry.id) || String(index),
        type,
        title: text(settings.title),
        subtitle: text(settings.subtitle),
        body: text(settings.body) || text(settings.text),
        image: image(settings.media_id) ?? image(settings.image_media_id),
        href: safeHref(settings.button_href) ?? safeHref(settings.href),
        buttonLabel: text(settings.button_label),
        category: text(settings.category),
        tag: text(settings.tag),
        limit: Number.isInteger(limit) && limit >= 1 && limit <= 24 ? limit : 8,
      },
    ];
  });

  return {
    name,
    tagline: text(site.tagline),
    logo: siteLogo ? { src: siteLogo.url_template.replace('{w}', '320'), alt: name } : companyLogo ? { src: companyLogo, alt: name } : null,
    theme: {
      primary,
      accent,
      onPrimary: textOn(primary),
      onAccent: textOn(accent),
      font: pick(theme.font, ['sans', 'serif', 'bangla'] as const, 'sans'),
      preset: pick(theme.preset, ['classic', 'modern', 'minimal'] as const, 'classic'),
    },
    announcement: text(header.announcement),
    showSearch: header.show_search !== false,
    menu: menu.length ? menu : [{ label: 'Home', href: '/' }, { label: 'Shop', href: '/products' }],
    sections,
    about: { title: text(about.title), body: text(about.body) },
    footer: { text: text(footer.text), links: links(footer.links) },
    chat: {
      whatsapp: whatsapp.length >= 6 ? whatsapp : null,
      messenger: /^[A-Za-z0-9._-]{2,120}$/.test(messenger) ? messenger : null,
    },
    seo: { title: text(seo.title), description: text(seo.description), image: image(seo.og_media_id) },
  };
}

export const whatsappLink = (number: string, message?: string) =>
  `https://wa.me/${number}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
export const messengerLink = (page: string) => `https://m.me/${encodeURIComponent(page)}`;
