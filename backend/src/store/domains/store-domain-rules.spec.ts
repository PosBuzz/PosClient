import {
  checkCustomHostname,
  dnsInstructions,
  isApexDomain,
} from './store-domain-rules';
import { CustomHostname } from './cloudflare-hostnames';
import {
  fromStored,
  recheckAfterMs,
  toStored,
} from './store-domain-sync.service';

const OPTIONS = {
  baseDomain: 'posbuzz.com',
  platformDomains: ['posbuzz-stg.shop', 'own-brand.com'],
};
const check = (raw: unknown) => checkCustomHostname(raw, OPTIONS);

describe('custom hostname rules', () => {
  it.each([
    ['www.myshop.com', 'www.myshop.com'],
    ['https://WWW.MyShop.com/', 'www.myshop.com'],
    ['  shop.myshop.com.bd ', 'shop.myshop.com.bd'],
    ['myshop.com.', 'myshop.com'],
    ['বাংলা.com', 'xn--54b7fta0cc.com'],
  ])('[BE-DOMR-001] %s is accepted as %s', (raw, hostname) => {
    expect(check(raw)).toMatchObject({ ok: true, hostname });
  });

  it.each([
    undefined,
    '',
    '   ',
    'myshop',
    'my shop.com',
    'www.myshop.com/path',
    'www.myshop.com:8080',
    'user@myshop.com',
    '*.myshop.com',
    '10.0.0.1',
    'www.myshop.123',
    '-bad.com',
    'bad-.com',
    `${'a'.repeat(64)}.com`,
    'com.bd',
    'shop.localhost',
    'shop.local',
    'shop.test',
    'shop.example',
    'a.b.onion',
    'posbuzz.com',
    'x.posbuzz.com',
    'posbuzz.xyz',
    'shop.posbuzz.cloud',
    'customers.posbuzz.duckdns.org',
    'x.duckdns.org',
    'deep.own-brand.com',
    'me.github.io',
    'a.workers.dev',
    'x.myshopify.com',
  ])('[BE-DOMR-002] %p is refused with a sentence', (raw) => {
    const result = check(raw);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.message).toMatch(/^[A-Z].*\.$/);
  });

  it('[BE-DOMR-003] a name that only looks like a platform name is the shop’s own', () => {
    expect(check('notposbuzz.com')).toMatchObject({ ok: true });
    expect(check('posbuzz.com.example-shop.com')).toMatchObject({ ok: true });
  });

  it('[BE-DOMR-004] only the bare domain is an apex, including two-part endings', () => {
    expect(isApexDomain('myshop.com')).toBe(true);
    expect(isApexDomain('myshop.com.bd')).toBe(true);
    expect(isApexDomain('www.myshop.com')).toBe(false);
    expect(isApexDomain('www.myshop.com.bd')).toBe(false);
    expect(check('myshop.com')).toMatchObject({ apex: true });
    expect(check('www.myshop.com')).toMatchObject({ apex: false });
  });

  it('[BE-DOMR-005] instructions name the CNAME first, then the TXT records, and warn only for a bare domain', () => {
    const cf = {
      id: '1',
      hostname: 'www.a.com',
      status: 'pending' as const,
      ssl: {
        status: 'pending_validation' as const,
        txt_records: [{ name: '_acme-challenge.www.a.com', value: 'v2' }],
        errors: [],
      },
      ownership: { name: '_cf-custom-hostname.www.a.com', value: 'v1' },
      errors: [],
    };
    const www = dnsInstructions('www.a.com', 'customers.posbuzz.com', cf);
    expect(www.records.map((r) => [r.type, r.name, r.value])).toEqual([
      ['CNAME', 'www.a.com', 'customers.posbuzz.com'],
      ['TXT', '_cf-custom-hostname.www.a.com', 'v1'],
      ['TXT', '_acme-challenge.www.a.com', 'v2'],
    ]);
    expect(www.note).toBeNull();
    const apex = dnsInstructions('a.com', 'customers.posbuzz.com', null);
    expect(apex.records).toHaveLength(1);
    expect(apex.note).toMatch(/www\.a\.com/);
  });

  it('[BE-DOMR-006] a fresh domain is looked at every minute, an old one every five, a stuck one every half hour, a Live one hourly', () => {
    expect(recheckAfterMs('WAITING_DNS', 60_000)).toBe(60_000);
    expect(recheckAfterMs('CHECKING', 20 * 60_000)).toBe(5 * 60_000);
    expect(recheckAfterMs('NEEDS_ATTENTION', 0)).toBe(30 * 60_000);
    expect(recheckAfterMs('LIVE', 0)).toBe(60 * 60_000);
  });

  it('[BE-DOMR-007] the stored records keep the ownership and certificate records Cloudflare stops sending, so the shop never loses a line it is still adding', () => {
    const first: CustomHostname = {
      id: '1',
      hostname: 'www.a.com',
      status: 'pending',
      ssl: {
        status: 'pending_validation',
        txt_records: [{ name: '_acme-challenge.www.a.com', value: 'v2' }],
        errors: [],
      },
      ownership: { name: '_cf-custom-hostname.www.a.com', value: 'v1' },
      errors: [],
    };
    // Cloudflare accepted the CNAME: it no longer sends the ownership record
    const accepted: CustomHostname = {
      ...first,
      status: 'active',
      ownership: null,
    };
    const stored = toStored(accepted, fromStored(toStored(first) as never));
    expect(stored.ownership).toEqual({
      name: '_cf-custom-hostname.www.a.com',
      value: 'v1',
    });
    expect(stored.ssl_txt_records).toEqual([
      { name: '_acme-challenge.www.a.com', value: 'v2' },
    ]);
    // An empty list of certificate records (a read that came too early) does not wipe the ones already shown
    const early: CustomHostname = {
      ...first,
      ssl: { ...first.ssl, txt_records: [] },
    };
    expect(
      toStored(early, fromStored(toStored(first) as never)).ssl_txt_records,
    ).toEqual([{ name: '_acme-challenge.www.a.com', value: 'v2' }]);
    // Nothing stored before, nothing sent now: nothing invented
    expect(
      toStored({
        ...first,
        ownership: null,
        ssl: { ...first.ssl, txt_records: [] },
      }),
    ).toMatchObject({ ownership: null, ssl_txt_records: [] });
    // New values from Cloudflare win over the stored ones
    const renewed = toStored(
      {
        ...first,
        ssl: { ...first.ssl, txt_records: [{ name: 'n', value: 'new' }] },
      },
      fromStored(toStored(first) as never),
    );
    expect(renewed.ssl_txt_records).toEqual([{ name: 'n', value: 'new' }]);
  });

  it('[BE-DOMR-008] while waiting for the certificate the instructions still list all three records: the CNAME, the ownership TXT and the certificate TXT', () => {
    const verification = {
      ownership: { name: '_cf-custom-hostname.www.a.com', value: 'v1' },
      ssl_txt_records: [{ name: '_acme-challenge.www.a.com', value: 'v2' }],
      errors: [],
    };
    const list = dnsInstructions(
      'www.a.com',
      'customers.posbuzz.com',
      fromStored(verification),
    );
    expect(list.records.map((r) => [r.type, r.name])).toEqual([
      ['CNAME', 'www.a.com'],
      ['TXT', '_cf-custom-hostname.www.a.com'],
      ['TXT', '_acme-challenge.www.a.com'],
    ]);
    // Owners whose DNS is on Cloudflare are told to keep the CNAME on "DNS only"
    expect(list.steps.join(' ')).toMatch(/Cloudflare.*DNS only/);
  });
});
