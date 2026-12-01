import {
  CfHostnameStatus,
  CfSslStatus,
  CloudflareError,
  CloudflareHostnamesPort,
  CustomHostname,
} from './cloudflare-hostnames';

interface WireRecord {
  txt_name?: string;
  txt_value?: string;
}
interface WireHostname {
  id: string;
  hostname: string;
  status: CfHostnameStatus;
  verification_errors?: string[];
  ownership_verification?: { name?: string; value?: string };
  ssl?: {
    status?: CfSslStatus;
    txt_name?: string;
    txt_value?: string;
    validation_records?: WireRecord[];
    validation_errors?: { message?: string }[];
  };
}
interface WireEnvelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: WireHostname | { id: string } | null;
}

/** Cloudflare's JSON as our `CustomHostname` */
export function fromWire(wire: WireHostname): CustomHostname {
  const records = [
    ...(wire.ssl?.validation_records ?? []),
    ...(wire.ssl?.txt_name ? [wire.ssl] : []),
  ]
    .filter((r): r is Required<WireRecord> => !!r.txt_name && !!r.txt_value)
    .map((r) => ({ name: r.txt_name, value: r.txt_value }));
  const unique = records.filter(
    (r, i) =>
      records.findIndex((o) => o.name === r.name && o.value === r.value) === i,
  );
  const owner = wire.ownership_verification;
  return {
    id: wire.id,
    hostname: wire.hostname,
    status: wire.status,
    ssl: {
      status: wire.ssl?.status ?? 'initializing',
      txt_records: unique,
      errors: (wire.ssl?.validation_errors ?? [])
        .map((e) => e.message ?? '')
        .filter(Boolean),
    },
    ownership:
      owner?.name && owner.value
        ? { name: owner.name, value: owner.value }
        : null,
    errors: wire.verification_errors ?? [],
  };
}

const TIMEOUT_MS = 10_000;

/**
 * The real Cloudflare API (`https://api.cloudflare.com/client/v4`). It is only built when `CF_API_TOKEN` and `CF_ZONE_ID` are
 * set; the token needs "Custom Hostnames: edit" on that one zone. Tests point `baseUrl` at `MockCloudflareServer`.
 */
export class HttpCloudflareHostnames implements CloudflareHostnamesPort {
  readonly name = 'cloudflare';

  constructor(
    private readonly options: {
      baseUrl?: string;
      zoneId: string;
      token: string;
      fetch?: typeof fetch;
    },
  ) {}

  private url(path = '') {
    const base = this.options.baseUrl ?? 'https://api.cloudflare.com/client/v4';
    return `${base}/zones/${encodeURIComponent(this.options.zoneId)}/custom_hostnames${path}`;
  }

  private async call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; envelope: WireEnvelope }> {
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(this.url(path), {
        method,
        headers: {
          authorization: `Bearer ${this.options.token}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new CloudflareError(
        'We could not reach Cloudflare. Please try again in a minute.',
        'unavailable',
        true,
      );
    }
    let envelope: WireEnvelope = {};
    try {
      envelope = (await response.json()) as WireEnvelope;
    } catch {
      // not JSON (a gateway page): handled by the status below
    }
    return { status: response.status, envelope };
  }

  private fail(status: number, envelope: WireEnvelope): never {
    const message = envelope.errors?.[0]?.message ?? '';
    const duplicate =
      status === 409 || envelope.errors?.some((e) => e.code === 1406);
    if (duplicate) {
      throw new CloudflareError(
        'This address is already connected.',
        'duplicate',
        false,
      );
    }
    if (status === 401 || status === 403) {
      throw new CloudflareError(
        'Custom domains are not set up correctly yet. Please contact PosBuzz support.',
        'auth',
        false,
      );
    }
    if (status === 429) {
      throw new CloudflareError(
        'Too many requests. Please try again in a minute.',
        'rate_limit',
        true,
      );
    }
    if (status >= 500 || status === 0) {
      throw new CloudflareError(
        'Cloudflare is not answering. Please try again in a minute.',
        'unavailable',
        true,
      );
    }
    throw new CloudflareError(
      message || 'Cloudflare did not accept this address.',
      'invalid',
      false,
    );
  }

  async create(hostname: string): Promise<CustomHostname> {
    const { status, envelope } = await this.call('POST', '', {
      hostname,
      ssl: {
        method: 'txt',
        type: 'dv',
        settings: { min_tls_version: '1.2' },
      },
    });
    if (status >= 300 || !envelope.success || !envelope.result) {
      this.fail(status, envelope);
    }
    return fromWire(envelope.result as WireHostname);
  }

  async get(id: string): Promise<CustomHostname | null> {
    const { status, envelope } = await this.call(
      'GET',
      `/${encodeURIComponent(id)}`,
    );
    if (status === 404) return null;
    if (status >= 300 || !envelope.success || !envelope.result) {
      this.fail(status, envelope);
    }
    return fromWire(envelope.result as WireHostname);
  }

  async remove(id: string): Promise<void> {
    const { status, envelope } = await this.call(
      'DELETE',
      `/${encodeURIComponent(id)}`,
    );
    if (status === 404) return;
    if (status >= 300 || envelope.success === false) {
      this.fail(status, envelope);
    }
  }
}
