import * as Joi from 'joi';

/**
 * The content of a storefront version (docs/online-store/PLAN.md section 5: `StorefrontVersion.data`): header, menu, look,
 * home page, about, footer, chat and SEO. The theme tabs write it and the storefront app reads exactly these keys
 * (D-092), including the settings of each home-page section. Unknown keys are refused so a typo cannot silently drop content, and `schema_version` lets a later release
 * migrate old versions.
 */
export const STOREFRONT_SCHEMA_VERSION = 1;

const text = (max: number) => Joi.string().trim().max(max).allow('');
// A path on the shop's own site (never `//other.site` or `/\other.site`) or a full web address
const link = Joi.string()
  .trim()
  .max(500)
  .pattern(/^(\/(?![/\\])\S*|https?:\/\/\S+)$/)
  .messages({ 'string.pattern.base': 'Links start with / or http(s)://' });
const color = Joi.string()
  .pattern(/^#[0-9a-fA-F]{6}$/)
  .messages({ 'string.pattern.base': 'must be a colour such as #1a2b3c' });

const menuItem = Joi.object({
  label: Joi.string().trim().min(1).max(60).required(),
  href: link.required(),
});

/** The settings the storefront app understands (D-092); anything else is refused */
const sectionSettings = Joi.object({
  title: text(120),
  subtitle: text(200),
  body: text(5000),
  text: text(5000),
  media_id: Joi.number().integer().positive().max(2147483647).allow(null),
  href: link.allow(''),
  button_href: link.allow(''),
  button_label: text(40),
  category: text(80),
  tag: text(80),
  limit: Joi.number().integer().min(1).max(24),
});

const section = Joi.object({
  id: Joi.string().trim().min(1).max(40).required(),
  type: Joi.string()
    .valid('hero', 'products', 'categories', 'banner', 'text', 'image_text')
    .required(),
  enabled: Joi.boolean().default(true),
  settings: sectionSettings.default({}),
});

export const storefrontSchema = Joi.object({
  schema_version: Joi.number().valid(STOREFRONT_SCHEMA_VERSION).required(),
  site: Joi.object({
    name: Joi.string().trim().min(1).max(80).required(),
    tagline: text(160).default(''),
    logo_media_id: Joi.number().integer().positive().allow(null).default(null),
  }).required(),
  theme: Joi.object({
    preset: Joi.string()
      .valid('classic', 'modern', 'minimal')
      .default('classic'),
    primary_color: color.default('#111827'),
    accent_color: color.default('#2563eb'),
    font: Joi.string().valid('sans', 'serif', 'bangla').default('sans'),
  }).default(),
  header: Joi.object({
    show_search: Joi.boolean().default(true),
    announcement: text(200).default(''),
  }).default(),
  menu: Joi.array().items(menuItem).max(12).default([]),
  home: Joi.object({
    sections: Joi.array().items(section).max(30).unique('id').default([]),
  }).default(),
  about: Joi.object({
    title: text(120).default(''),
    body: text(5000).default(''),
  }).default(),
  footer: Joi.object({
    text: text(500).default(''),
    links: Joi.array().items(menuItem).max(20).default([]),
  }).default(),
  chat: Joi.object({
    whatsapp: Joi.string()
      .pattern(/^[0-9+]{6,20}$/)
      .messages({
        'string.pattern.base': 'must be 6 to 20 digits, with or without +',
      })
      .allow('')
      .default(''),
    messenger_page: text(120).default(''),
  }).default(),
  seo: Joi.object({
    title: text(70).default(''),
    description: text(200).default(''),
    og_media_id: Joi.number().integer().positive().allow(null).default(null),
  }).default(),
}).required();

export type StorefrontData = {
  schema_version: number;
  site: { name: string; tagline: string; logo_media_id: number | null };
  theme: {
    preset: string;
    primary_color: string;
    accent_color: string;
    font: string;
  };
  header: { show_search: boolean; announcement: string };
  menu: { label: string; href: string }[];
  home: { sections: Record<string, unknown>[] };
  about: { title: string; body: string };
  footer: { text: string; links: { label: string; href: string }[] };
  chat: { whatsapp: string; messenger_page: string };
  seo: { title: string; description: string; og_media_id: number | null };
};

export type StorefrontValidation =
  | { ok: true; data: StorefrontData }
  | { ok: false; message: string };

const PLACES: Record<string, string> = {
  site: 'Shop name and logo',
  theme: 'Look',
  header: 'Header',
  menu: 'Menu',
  home: 'Home page',
  sections: 'section',
  about: 'About page',
  footer: 'Footer',
  links: 'link',
  chat: 'Chat',
  seo: 'Search settings',
};

/** `['home', 'sections', 0, 'settings', 'title']` becomes `Home page section 1 title`: no field paths on screen */
function place(path: Array<string | number>): string {
  const words: string[] = [];
  for (const part of path) {
    if (typeof part === 'number') words.push(String(part + 1));
    else if (part !== 'settings') {
      words.push(PLACES[part] ?? part.replace(/_/g, ' '));
    }
  }
  const text = words.join(' ') || 'the content';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Checks a version's content and fills in defaults. The message is plain words for the person editing the site. */
export function validateStorefrontData(input: unknown): StorefrontValidation {
  const { value, error } = storefrontSchema.validate(input, {
    abortEarly: true,
    convert: false,
    stripUnknown: false,
    errors: { label: false },
  });
  if (error) {
    const detail = error.details[0];
    const problem = `${place(detail.path)} ${detail.message.replace(/"/g, '')}`;
    return {
      ok: false,
      message: `The site content is not valid: ${problem.slice(0, 160)}.`,
    };
  }
  return { ok: true, data: value as StorefrontData };
}

/** The first draft of a new store: the shop's name, a classic look, a menu with the basics, and nothing else yet */
export function defaultStorefrontData(shopName: string): StorefrontData {
  const name = shopName.trim().slice(0, 80) || 'My shop';
  // Valid by construction (a test checks it), so the defaults of the schema are applied without a failure branch
  return storefrontSchema.validate({
    schema_version: STOREFRONT_SCHEMA_VERSION,
    site: { name },
    menu: [
      { label: 'Home', href: '/' },
      { label: 'Shop', href: '/products' },
    ],
  }).value as StorefrontData;
}
