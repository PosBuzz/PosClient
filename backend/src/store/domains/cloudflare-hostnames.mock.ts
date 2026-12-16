import { createHash } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import {
  CfHostnameStatus,
  CfSslStatus,
  CloudflareError,
  CloudflareHostnamesPort,
  CustomHostname,
} from './cloudflare-hostnames';

/** How a mock hostname behaves over the calls that read it */
export type MockOutcome =
  /** pending, then checking, then active (the default) */
  | 'activate'
  /** the DNS records are never found */
  | 'never'
  /** Cloudflare refuses the address */
  | 'blocked'
  /** the certificate check times out */
  | 'ssl_timeout'
  /** active at once (for tests that are not about the wait) */
  | 'instant';

interface Entry {
  id: string;
  hostname: string;
  reads: number;
  outcome: MockOutcome;
}

/**
 * The behaviour of Cloudflare's custom-hostname API, in memory (docs/online-store/PLAN.md 27.2). `InMemoryCloudflareHostnames`
 * (the port) and `MockCloudflareServer` (the wire) are two doors to this one object. Unless a test scripts an outcome, the
 * hostname's first label decides, so the development stack can show every state: `pending-…` is never found, `blocked-…`
 * is refused, `timeout-…` times out the certificate, anything else becomes active after two more reads.
 */
export class MockCloudflareState {
  private readonly entries = new Map<string, Entry>();
  private readonly scripted = new Map<string, MockOutcome>();
  private counter = 0;
  /** Every call, to assert on what the service asked */
  readonly calls: { method: 'create' | 'get' | 'remove'; arg: string }[] = [];
  /** The next call fails this way, once */
  failNext?: CloudflareError;
  /** The next read (`get`) fails this way, once; creates and removes are not touched */
  failNextGet?: CloudflareError;

  /** Forget everything (tests call this between cases) */
  reset() {
    this.entries.clear();
    this.scripted.clear();
    this.calls.length = 0;
    this.failNext = undefined;
    this.failNextGet = undefined;
    this.counter = 0;
  }

  script(hostname: string, outcome: MockOutcome) {
    this.scripted.set(hostname, outcome);
    for (const entry of this.entries.values()) {
      if (entry.hostname === hostname) entry.outcome = outcome;
    }
  }

  private outcomeFor(hostname: string): MockOutcome {
    const scripted = this.scripted.get(hostname);
    if (scripted) return scripted;
    const label = hostname.split('.')[0];
    if (label.startsWith('pending-')) return 'never';
    if (label.startsWith('blocked-')) return 'blocked';
    if (label.startsWith('timeout-')) return 'ssl_timeout';
    return 'activate';
  }

  private maybeFail() {
    const error = this.failNext;
    this.failNext = undefined;
    if (error) throw error;
  }

  private view(entry: Entry): CustomHostname {
    // As at the real API: a new hostname has the ownership record only (`reads` is 0 until the first read). The first read
    // brings the certificate records and does not move the scripted timeline on, so the scripts count reads after it.
    const n = Math.max(0, entry.reads - 1);
    let status: CfHostnameStatus = 'pending';
    let ssl: CfSslStatus = 'pending_validation';
    let errors: string[] = [];
    let sslErrors: string[] = [];
    switch (entry.outcome) {
      case 'instant':
        status = 'active';
        ssl = 'active';
        break;
      case 'activate':
        if (n >= 3) {
          status = 'active';
          ssl = 'active';
        } else if (n === 2) {
          status = 'active';
          ssl = 'pending_issuance';
        }
        break;
      case 'never':
        errors = [
          `custom hostname does not CNAME to this zone: ${entry.hostname}`,
        ];
        break;
      case 'blocked':
        status = 'blocked';
        ssl = 'initializing';
        break;
      case 'ssl_timeout':
        if (n >= 2) {
          status = 'active';
          ssl = 'validation_timed_out';
          sslErrors = ['Certificate validation timed out.'];
        }
        break;
    }
    if (entry.reads === 0 && ssl === 'pending_validation') ssl = 'initializing';
    const digest = createHash('sha256').update(entry.hostname).digest('hex');
    return {
      id: entry.id,
      hostname: entry.hostname,
      status,
      ssl: {
        status: ssl,
        txt_records:
          ssl === 'active' || entry.reads === 0
            ? []
            : [
                {
                  name: `_acme-challenge.${entry.hostname}`,
                  value: digest.slice(0, 43),
                },
              ],
        errors: sslErrors,
      },
      ownership:
        status === 'active'
          ? null
          : {
              name: `_cf-custom-hostname.${entry.hostname}`,
              value: `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`,
            },
      errors,
    };
  }

  create(hostname: string): CustomHostname {
    this.calls.push({ method: 'create', arg: hostname });
    this.maybeFail();
    for (const entry of this.entries.values()) {
      if (entry.hostname === hostname) {
        throw new CloudflareError(
          'This address is already connected.',
          'duplicate',
          false,
        );
      }
    }
    this.counter += 1;
    const id = `mock-ch-${this.counter.toString().padStart(6, '0')}`;
    const entry: Entry = {
      id,
      hostname,
      reads: 0,
      outcome: this.outcomeFor(hostname),
    };
    this.entries.set(id, entry);
    return this.view(entry);
  }

  get(id: string): CustomHostname | null {
    this.calls.push({ method: 'get', arg: id });
    const readError = this.failNextGet;
    this.failNextGet = undefined;
    if (readError) throw readError;
    this.maybeFail();
    const entry = this.entries.get(id);
    if (!entry) return null;
    entry.reads += 1;
    return this.view(entry);
  }

  remove(id: string): void {
    this.calls.push({ method: 'remove', arg: id });
    this.maybeFail();
    this.entries.delete(id);
  }

  has(hostname: string): boolean {
    return [...this.entries.values()].some((e) => e.hostname === hostname);
  }

  get size() {
    return this.entries.size;
  }
}

/** The mock as the port: what `CF_HOSTNAMES_PROVIDER=mock` (the default outside production) and the unit and integration tests use */
export class InMemoryCloudflareHostnames implements CloudflareHostnamesPort {
  readonly name = 'mock';
  constructor(
    readonly state: MockCloudflareState = new MockCloudflareState(),
  ) {}
  create(hostname: string) {
    return Promise.resolve().then(() => this.state.create(hostname));
  }
  get(id: string) {
    return Promise.resolve().then(() => this.state.get(id));
  }
  remove(id: string) {
    return Promise.resolve().then(() => this.state.remove(id));
  }
}

const wire = (h: CustomHostname) => ({
  id: h.id,
  hostname: h.hostname,
  status: h.status,
  verification_errors: h.errors,
  ownership_verification: h.ownership
    ? { type: 'txt', name: h.ownership.name, value: h.ownership.value }
    : undefined,
  ssl: {
    status: h.ssl.status,
    method: 'txt',
    type: 'dv',
    validation_records: h.ssl.txt_records.map((r) => ({
      status: 'pending',
      txt_name: r.name,
      txt_value: r.value,
    })),
    validation_errors: h.ssl.errors.map((message) => ({ message })),
  },
});

const STATUS_OF: Record<CloudflareError['code'], number> = {
  duplicate: 409,
  invalid: 400,
  auth: 403,
  rate_limit: 429,
  unavailable: 503,
};

/**
 * Cloudflare's wire protocol over HTTP (`/zones/{zone}/custom_hostnames`, the `{success, errors, result}` envelope, bearer
 * token) on a local port, in front of a `MockCloudflareState`. It lets `HttpCloudflareHostnames` be tested for real.
 */
export class MockCloudflareServer {
  readonly state: MockCloudflareState;
  private server?: Server;

  constructor(
    private readonly options: {
      zoneId: string;
      token: string;
      state?: MockCloudflareState;
    },
  ) {
    this.state = options.state ?? new MockCloudflareState();
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(0, '127.0.0.1', resolve),
    );
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise((resolve) => server.close(resolve));
  }

  private send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.headers.authorization !== `Bearer ${this.options.token}`) {
      return this.send(res, 403, {
        success: false,
        errors: [{ code: 10000, message: 'Authentication error' }],
        result: null,
      });
    }
    const match = /^\/zones\/([^/]+)\/custom_hostnames(?:\/([^/]+))?$/.exec(
      req.url ?? '',
    );
    if (!match || match[1] !== this.options.zoneId) {
      return this.send(res, 404, {
        success: false,
        errors: [{ code: 7003, message: 'Could not route to the resource' }],
        result: null,
      });
    }
    try {
      if (req.method === 'POST' && !match[2]) {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as {
          hostname?: string;
        };
        if (!body.hostname) {
          return this.send(res, 400, {
            success: false,
            errors: [{ code: 1400, message: 'hostname is required' }],
            result: null,
          });
        }
        return this.send(res, 200, {
          success: true,
          errors: [],
          result: wire(this.state.create(body.hostname)),
        });
      }
      if (req.method === 'GET' && match[2]) {
        const found = this.state.get(match[2]);
        return found
          ? this.send(res, 200, {
              success: true,
              errors: [],
              result: wire(found),
            })
          : this.send(res, 404, {
              success: false,
              errors: [{ code: 1409, message: 'Custom hostname not found' }],
              result: null,
            });
      }
      if (req.method === 'DELETE' && match[2]) {
        this.state.remove(match[2]);
        return this.send(res, 200, {
          success: true,
          errors: [],
          result: { id: match[2] },
        });
      }
      return this.send(res, 405, { success: false, errors: [], result: null });
    } catch (error) {
      if (error instanceof CloudflareError) {
        return this.send(res, STATUS_OF[error.code], {
          success: false,
          errors: [
            {
              code: error.code === 'duplicate' ? 1406 : 1000,
              message: error.message,
            },
          ],
          result: null,
        });
      }
      return this.send(res, 500, { success: false, errors: [], result: null });
    }
  }
}
