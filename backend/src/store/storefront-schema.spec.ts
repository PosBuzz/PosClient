import {
  defaultStorefrontData,
  STOREFRONT_SCHEMA_VERSION,
  validateStorefrontData,
} from './storefront-schema';

const minimal = () => ({
  schema_version: STOREFRONT_SCHEMA_VERSION,
  site: { name: 'Rupkotha' },
});

describe('storefront version content', () => {
  it('[BE-STORE-010] the smallest valid content gets every default filled in', () => {
    const result = validateStorefrontData(minimal());
    expect(result).toMatchObject({
      ok: true,
      data: {
        site: { name: 'Rupkotha', tagline: '', logo_media_id: null },
        theme: { preset: 'classic', font: 'sans' },
        header: { show_search: true },
        menu: [],
        home: { sections: [] },
        seo: { title: '', og_media_id: null },
      },
    });
  });

  it('[BE-STORE-011] the default first draft is valid and carries the shop name and a basic menu', () => {
    const data = defaultStorefrontData('  Rupkotha Fashion  ');
    expect(data.site.name).toBe('Rupkotha Fashion');
    expect(data.menu.map((item) => item.label)).toEqual(['Home', 'Shop']);
    expect(validateStorefrontData(data).ok).toBe(true);
    expect(defaultStorefrontData('   ').site.name).toBe('My shop');
    expect(defaultStorefrontData('x'.repeat(200)).site.name).toHaveLength(80);
  });

  it.each([
    ['a wrong schema version', { ...minimal(), schema_version: 2 }],
    ['no site name', { schema_version: 1, site: {} }],
    ['a site name that is empty', { schema_version: 1, site: { name: ' ' } }],
    ['an unknown top-level key', { ...minimal(), colour: 'red' }],
    ['a bad colour', { ...minimal(), theme: { primary_color: 'red' } }],
    ['an unknown theme preset', { ...minimal(), theme: { preset: 'neon' } }],
    [
      'a menu link that is not a path or URL',
      { ...minimal(), menu: [{ label: 'x', href: 'javascript:alert(1)' }] },
    ],
    [
      'a menu that is too long',
      {
        ...minimal(),
        menu: Array.from({ length: 13 }, () => ({ label: 'x', href: '/' })),
      },
    ],
    [
      'an unknown section type',
      { ...minimal(), home: { sections: [{ id: 'a', type: 'script' }] } },
    ],
    [
      'a WhatsApp number with letters',
      { ...minimal(), chat: { whatsapp: 'call me' } },
    ],
    [
      'an SEO title that is too long',
      { ...minimal(), seo: { title: 'x'.repeat(71) } },
    ],
    ['text instead of an object', 'hello'],
    ['nothing', undefined],
  ])('[BE-STORE-012] %s is refused with a plain message', (_name, input) => {
    const result = validateStorefrontData(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/^The site content is not valid: /);
      expect(result.message).not.toContain('"');
      expect(result.message.length).toBeLessThanOrEqual(200);
    }
  });

  it('[BE-STORE-013] a full page with sections, menu, footer and chat is accepted unchanged', () => {
    const input = {
      ...minimal(),
      theme: {
        preset: 'modern',
        primary_color: '#112233',
        accent_color: '#AABBCC',
        font: 'bangla',
      },
      header: { show_search: false, announcement: 'Eid sale' },
      menu: [{ label: 'Shop', href: 'https://example.com/shop' }],
      home: {
        sections: [
          {
            id: 'hero1',
            type: 'hero',
            enabled: false,
            settings: { title: 'Hi' },
          },
        ],
      },
      about: { title: 'About', body: 'We sell clothes.' },
      footer: {
        text: '© Rupkotha',
        links: [{ label: 'Terms', href: '/terms' }],
      },
      chat: { whatsapp: '+8801712345678', messenger_page: 'rupkotha' },
      seo: { title: 'Rupkotha', description: 'Clothes', og_media_id: 4 },
    };
    const result = validateStorefrontData(input);
    expect(result).toMatchObject({ ok: true, data: input });
  });

  it('[BE-SPUB-100] section settings take only the keys the storefront reads, and links cannot leave the site by a backslash or double slash', () => {
    const withSettings = (settings: object) => ({
      ...minimal(),
      home: { sections: [{ id: 'a', type: 'hero', settings }] },
    });
    expect(
      validateStorefrontData(
        withSettings({
          title: 'Hi',
          media_id: 3,
          button_href: '/products',
          limit: 8,
        }),
      ).ok,
    ).toBe(true);
    for (const settings of [
      { html: 'x' },
      { href: '//evil.example' },
      { href: '/\\evil.example' },
      { limit: 25 },
    ]) {
      const result = validateStorefrontData(withSettings(settings));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toMatch(
          /^The site content is not valid: Home page section 1 /,
        );
      }
    }
  });
});
