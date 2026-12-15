import { domainToASCII } from 'url';
import { CustomHostname } from './cloudflare-hostnames';

/**
 * What may be typed as a shop's own website address, and what the shop is told to do at its domain registrar
 * (docs/online-store/PLAN.md 4.3). Pure: no database, no config, so every rule is tested one by one.
 */

/** Names that never belong to a shop: our own and the ones the internet keeps for itself */
const RESERVED_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'test',
  'invalid',
  'example',
  'arpa',
  'onion',
];

/** Platform domains that are always off limits, besides the ones configured (`STORE_PLATFORM_DOMAINS`) */
export const BUILT_IN_PLATFORM_DOMAINS = [
  'posbuzz.xyz',
  'posbuzz.cloud',
  'posbuzz.com',
  'posbuzz.duckdns.org',
];

/** Shared hosting and tunnelling domains: a shop does not own them, so Cloudflare cannot verify them either */
const SHARED_DOMAINS = [
  'cloudflare.com',
  'duckdns.org',
  'workers.dev',
  'pages.dev',
  'github.io',
  'vercel.app',
  'netlify.app',
  'herokuapp.com',
  'ngrok.io',
  'ngrok-free.app',
  'trycloudflare.com',
  'blogspot.com',
  'wordpress.com',
  'myshopify.com',
  'wixsite.com',
  'facebook.com',
  'google.com',
];

/** Second-level suffixes under which a name is still one label from the registrable domain (`myshop.com.bd`, `shop.co.uk`) */
const TWO_PART_SUFFIXES = new Set([
  'com.bd',
  'net.bd',
  'org.bd',
  'edu.bd',
  'gov.bd',
  'ac.bd',
  'info.bd',
  'co.uk',
  'org.uk',
  'com.au',
  'co.in',
  'com.pk',
  'co.nz',
  'com.sg',
  'com.my',
  'co.za',
]);

export interface HostnameRuleOptions {
  /** `STORE_BASE_DOMAIN`: the free addresses live under it */
  baseDomain: string;
  /** Every other domain the platform runs on, and the CNAME target's own domain */
  platformDomains: string[];
}

export type HostnameCheck =
  | { ok: true; hostname: string; apex: boolean }
  | { ok: false; message: string };

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const underDomain = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

/** Whether a name is the registrable domain itself (`myshop.com`), which cannot carry the CNAME most registrars refuse at the root */
export function isApexDomain(hostname: string): boolean {
  const labels = hostname.split('.');
  if (labels.length === 2) return true;
  return (
    labels.length === 3 && TWO_PART_SUFFIXES.has(labels.slice(1).join('.'))
  );
}

/**
 * The lowercase, ASCII form of what the owner typed, or the reason it cannot be used. A pasted `https://www.myshop.com/` is
 * accepted as `www.myshop.com`; a path, port, wildcard, address, platform name or reserved name is not.
 */
export function checkCustomHostname(
  raw: unknown,
  options: HostnameRuleOptions,
): HostnameCheck {
  const fail = (message: string): HostnameCheck => ({ ok: false, message });
  if (typeof raw !== 'string') return fail('Type your website address.');
  let text = raw.trim().toLowerCase();
  text = text.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!text) return fail('Type your website address, like www.myshop.com.');
  if (/[\s/\\?#@:]/.test(text)) {
    return fail(
      'Type only the address, like www.myshop.com, without a path, a port or spaces.',
    );
  }
  if (text.includes('*')) return fail('A wildcard address cannot be used.');
  const host = domainToASCII(text.replace(/\.$/, ''));
  if (!host || host.length > 253) {
    return fail('That does not look like a website address.');
  }
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) {
    return fail('That does not look like a website address.');
  }
  const tld = labels[labels.length - 1];
  if (/^[0-9]+$/.test(tld)) {
    return fail('An IP address cannot be used. Type a domain name.');
  }
  if (!/^[a-z]{2,63}$/.test(tld) && !tld.startsWith('xn--')) {
    return fail('That does not look like a website address.');
  }
  if (RESERVED_SUFFIXES.includes(tld)) {
    return fail('This address cannot be used for a shop website.');
  }
  const platform = [
    options.baseDomain,
    ...options.platformDomains,
    ...BUILT_IN_PLATFORM_DOMAINS,
  ].filter(Boolean);
  if (platform.some((domain) => underDomain(host, domain))) {
    return fail(
      'This address belongs to PosBuzz. Type the website address you own.',
    );
  }
  if (SHARED_DOMAINS.some((domain) => underDomain(host, domain))) {
    return fail('You can only connect a domain that you own.');
  }
  if (TWO_PART_SUFFIXES.has(host)) {
    return fail(
      'That is only the ending of an address. Type the full address.',
    );
  }
  return { ok: true, hostname: host, apex: isApexDomain(host) };
}

export interface DnsRecord {
  /** What the record is for, in words */
  purpose: string;
  type: 'CNAME' | 'TXT';
  /** The name to type in the "Host" or "Name" box of the registrar */
  name: string;
  value: string;
}

export interface DnsInstructions {
  records: DnsRecord[];
  /** Plain-words steps */
  steps: string[];
  /** Shown when the address is the bare domain */
  note: string | null;
}

/**
 * The records the shop adds at its registrar and what to say about them. The CNAME points the address at us; the two TXT
 * records let Cloudflare confirm the domain is theirs and make the security certificate before the switch, so the site
 * does not go down while it moves (PLAN 4.3).
 */
export function dnsInstructions(
  hostname: string,
  cnameTarget: string,
  cloudflare: CustomHostname | null,
): DnsInstructions {
  const records: DnsRecord[] = [
    {
      purpose: 'Sends visitors to your PosBuzz website',
      type: 'CNAME',
      name: hostname,
      value: cnameTarget,
    },
  ];
  if (cloudflare?.ownership) {
    records.push({
      purpose: 'Shows that the domain is yours',
      type: 'TXT',
      name: cloudflare.ownership.name,
      value: cloudflare.ownership.value,
    });
  }
  for (const record of cloudflare?.ssl.txt_records ?? []) {
    records.push({
      purpose: 'Lets us make the security (https) certificate',
      type: 'TXT',
      name: record.name,
      value: record.value,
    });
  }
  const apex = isApexDomain(hostname);
  return {
    records,
    steps: [
      'Sign in where you bought your domain (your registrar) and open its DNS settings.',
      'Add each record below exactly as shown. In the "Host" or "Name" box, some registrars want only the part before your domain.',
      'If your domain uses Cloudflare for its DNS, set the CNAME record to "DNS only" (the grey cloud, not the orange one).',
      'Save, then come back. This page checks by itself. It can take a few minutes, and up to a day at some registrars.',
    ],
    note: apex
      ? `Most registrars do not allow this kind of record on a bare domain like ${hostname}. We suggest www.${hostname} as your shop address and forwarding ${hostname} to it at your registrar. If your domain uses Cloudflare for its DNS, the bare domain works too.`
      : null,
  };
}
