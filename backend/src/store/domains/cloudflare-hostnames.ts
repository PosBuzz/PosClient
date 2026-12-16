/**
 * The part of Cloudflare for SaaS the Online Store uses: Custom Hostnames (docs/online-store/PLAN.md 4.3). The service talks
 * to this port only. `InMemoryCloudflareHostnames` and `MockCloudflareServer` (the mock of PLAN 27.2) and
 * `HttpCloudflareHostnames` (the real API) must behave the same; `cloudflare-hostnames.contract.spec.ts` runs one set of
 * tests against all of them, so the real API can be swapped in.
 */

/** Cloudflare's `status` of a custom hostname (the ownership side) */
export type CfHostnameStatus =
  | 'pending'
  | 'active'
  | 'moved'
  | 'pending_deletion'
  | 'deleted'
  | 'blocked';

/** Cloudflare's `ssl.status` (the certificate side) */
export type CfSslStatus =
  | 'initializing'
  | 'pending_validation'
  | 'pending_issuance'
  | 'pending_deployment'
  | 'active'
  | 'validation_timed_out'
  | 'issuance_timed_out'
  | 'deployment_timed_out'
  | 'deleted'
  | 'expired';

export interface CfTxtRecord {
  name: string;
  value: string;
}

export interface CustomHostname {
  id: string;
  hostname: string;
  status: CfHostnameStatus;
  ssl: {
    status: CfSslStatus;
    /** The TXT records that validate the certificate (DCV), when Cloudflare has made them */
    txt_records: CfTxtRecord[];
    errors: string[];
  };
  /** The TXT record that proves the shop owns the domain (pre-validation) */
  ownership: CfTxtRecord | null;
  /** What Cloudflare says is wrong with the DNS or the ownership, in its own words */
  errors: string[];
}

/** A failure of the call itself. `retryable` ones (timeouts, 429, 5xx) are tried again by the poller; the rest are shown. */
export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'duplicate'
      | 'invalid'
      | 'auth'
      | 'rate_limit'
      | 'unavailable',
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'CloudflareError';
  }
}

export interface CloudflareHostnamesPort {
  readonly name: string;
  /** `POST /zones/{zone}/custom_hostnames` with `ssl {method: txt, type: dv}`; a hostname that already exists is a `duplicate` error */
  create(hostname: string): Promise<CustomHostname>;
  /** `GET /custom_hostnames/{id}`; null when Cloudflare has no such hostname */
  get(id: string): Promise<CustomHostname | null>;
  /** `DELETE /custom_hostnames/{id}`; deleting one that is already gone is not an error */
  remove(id: string): Promise<void>;
}

export const CLOUDFLARE_HOSTNAMES = Symbol('CLOUDFLARE_HOSTNAMES');

/** What the shop sees for one custom hostname, decided from Cloudflare's two statuses (PLAN 4.3 step 3) */
export type DomainState =
  | { status: 'WAITING_DNS'; reason: null }
  | { status: 'CHECKING'; reason: null }
  | { status: 'LIVE'; reason: null }
  | { status: 'NEEDS_ATTENTION'; reason: string };

const SSL_FAILED: Partial<Record<CfSslStatus, string>> = {
  validation_timed_out:
    'The security certificate could not be checked in time. Check that the records below are in your domain settings, then remove the domain and add it again.',
  issuance_timed_out:
    'The security certificate could not be made in time. Remove the domain and add it again.',
  deployment_timed_out:
    'The security certificate could not be switched on in time. Remove the domain and add it again.',
  deleted: 'The connection was removed. Add the domain again.',
  expired:
    'The security certificate ran out. Remove the domain and add it again.',
};

/**
 * Cloudflare's statuses in the shop's four words. Waiting for DNS: Cloudflare has not seen the records yet. Checking: it has,
 * and the certificate is being made. Live: both are `active`. Needs attention: Cloudflare gave up or refused.
 */
export function stateOf(hostname: CustomHostname): DomainState {
  if (hostname.status === 'blocked') {
    return {
      status: 'NEEDS_ATTENTION',
      reason: 'This address cannot be used. Please contact PosBuzz support.',
    };
  }
  if (
    hostname.status === 'moved' ||
    hostname.status === 'deleted' ||
    hostname.status === 'pending_deletion'
  ) {
    return {
      status: 'NEEDS_ATTENTION',
      reason:
        'The address no longer points to PosBuzz. Check your domain settings or add the domain again.',
    };
  }
  const failed = SSL_FAILED[hostname.ssl.status];
  if (failed) return { status: 'NEEDS_ATTENTION', reason: failed };
  if (hostname.status === 'active' && hostname.ssl.status === 'active') {
    return { status: 'LIVE', reason: null };
  }
  if (
    hostname.status === 'pending' &&
    (hostname.ssl.status === 'initializing' ||
      hostname.ssl.status === 'pending_validation')
  ) {
    return { status: 'WAITING_DNS', reason: null };
  }
  return { status: 'CHECKING', reason: null };
}
