import {
  CloudflareHostnamesPort,
  CustomHostname,
  stateOf,
} from './cloudflare-hostnames';
import { HttpCloudflareHostnames } from './cloudflare-hostnames.http';
import {
  InMemoryCloudflareHostnames,
  MockCloudflareServer,
  MockCloudflareState,
} from './cloudflare-hostnames.mock';

const ZONE = 'zone-123';
const TOKEN = 'secret-token';

interface Door {
  port: CloudflareHostnamesPort;
  state: MockCloudflareState;
  stop(): Promise<void>;
}

const doors: [string, () => Promise<Door>][] = [
  [
    'in-memory mock',
    () => {
      const port = new InMemoryCloudflareHostnames();
      return Promise.resolve({
        port,
        state: port.state,
        stop: () => Promise.resolve(),
      });
    },
  ],
  [
    'real HTTP adapter against the mock server',
    async () => {
      const server = new MockCloudflareServer({ zoneId: ZONE, token: TOKEN });
      const baseUrl = await server.start();
      return {
        port: new HttpCloudflareHostnames({
          baseUrl,
          zoneId: ZONE,
          token: TOKEN,
        }),
        state: server.state,
        stop: () => server.stop(),
      };
    },
  ],
];

/** One contract for every adapter: when the real API is switched on, it must answer like this (PLAN 27.2) */
describe.each(doors)('custom hostname contract: %s', (_name, open) => {
  let door: Door;
  beforeEach(async () => {
    door = await open();
  });
  afterEach(async () => {
    await door.stop();
  });

  it('[BE-CFH-001] a new hostname is pending with an ownership record only, the first read brings the certificate record, and three more reads later it is active', async () => {
    const made = await door.port.create('www.shop.com');
    expect(made.hostname).toBe('www.shop.com');
    expect(made.id).toBeTruthy();
    expect(stateOf(made).status).toBe('WAITING_DNS');
    expect(made.ownership?.name).toBe('_cf-custom-hostname.www.shop.com');
    // As at the real API: no certificate record in the answer to the create
    expect(made.ssl.txt_records).toEqual([]);
    const first = (await door.port.get(made.id))!;
    expect(first.ssl.txt_records).toEqual([
      { name: '_acme-challenge.www.shop.com', value: expect.any(String) },
    ]);
    expect(first.ownership?.name).toBe('_cf-custom-hostname.www.shop.com');
    const seen: string[] = [];
    let last: CustomHostname | null = null;
    for (let i = 0; i < 3; i += 1) {
      last = await door.port.get(made.id);
      seen.push(stateOf(last!).status);
    }
    expect(seen).toEqual(['WAITING_DNS', 'CHECKING', 'LIVE']);
    expect(last!.status).toBe('active');
    expect(last!.ssl.status).toBe('active');
  });

  it('[BE-CFH-002] failure states: never found stays waiting with the reason, refused and timed out need attention', async () => {
    const never = await door.port.create('pending-a.com');
    const blocked = await door.port.create('blocked-a.com');
    const slow = await door.port.create('timeout-a.com');
    for (let i = 0; i < 3; i += 1) {
      await door.port.get(never.id);
      await door.port.get(slow.id);
    }
    const stillNever = (await door.port.get(never.id))!;
    expect(stateOf(stillNever).status).toBe('WAITING_DNS');
    expect(stillNever.errors[0]).toMatch(/CNAME/);
    expect(stateOf(blocked).status).toBe('NEEDS_ATTENTION');
    const timedOut = (await door.port.get(slow.id))!;
    expect(timedOut.ssl.status).toBe('validation_timed_out');
    expect(timedOut.ssl.errors).toEqual(['Certificate validation timed out.']);
    expect(stateOf(timedOut).status).toBe('NEEDS_ATTENTION');
  });

  it('[BE-CFH-003] the same hostname twice is a duplicate; removing it frees the name, reading it gives null, removing again is quiet', async () => {
    const made = await door.port.create('www.shop.com');
    await expect(door.port.create('www.shop.com')).rejects.toMatchObject({
      code: 'duplicate',
      retryable: false,
    });
    await door.port.remove(made.id);
    expect(await door.port.get(made.id)).toBeNull();
    await expect(door.port.remove(made.id)).resolves.toBeUndefined();
    await expect(door.port.create('www.shop.com')).resolves.toBeDefined();
  });

  it('[BE-CFH-004] rate limit and outage errors are retryable, a refusal is not', async () => {
    const { CloudflareError } = await import('./cloudflare-hostnames');
    for (const [code, retryable] of [
      ['rate_limit', true],
      ['unavailable', true],
      ['invalid', false],
      ['auth', false],
    ] as const) {
      door.state.failNext = new CloudflareError('x', code, retryable);
      await expect(door.port.get('mock-ch-000001')).rejects.toMatchObject({
        code,
        retryable,
      });
    }
  });
});

describe('the real adapter’s requests', () => {
  it('[BE-CFH-005] sends the token to the zone with TXT DV certificates and reports a network failure as retryable', async () => {
    const calls: [string, RequestInit][] = [];
    const port = new HttpCloudflareHostnames({
      zoneId: ZONE,
      token: TOKEN,
      fetch: (url: string, init: RequestInit) => {
        calls.push([url, init]);
        return Promise.reject(new Error('offline'));
      },
    });
    await expect(port.create('www.shop.com')).rejects.toMatchObject({
      code: 'unavailable',
      retryable: true,
    });
    expect(calls[0][0]).toBe(
      'https://api.cloudflare.com/client/v4/zones/zone-123/custom_hostnames',
    );
    expect(calls[0][1].method).toBe('POST');
    expect((calls[0][1].headers as Record<string, string>).authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(JSON.parse(calls[0][1].body as string)).toMatchObject({
      hostname: 'www.shop.com',
      ssl: { method: 'txt', type: 'dv' },
    });
  });

  it('[BE-CFH-006] a wrong token is an auth error with no detail from Cloudflare shown', async () => {
    const server = new MockCloudflareServer({ zoneId: ZONE, token: TOKEN });
    const baseUrl = await server.start();
    try {
      const port = new HttpCloudflareHostnames({
        baseUrl,
        zoneId: ZONE,
        token: 'nope',
      });
      await expect(port.create('www.shop.com')).rejects.toMatchObject({
        code: 'auth',
        retryable: false,
        message: expect.stringContaining('PosBuzz support'),
      });
    } finally {
      await server.stop();
    }
  });
});

describe('Cloudflare statuses in the shop’s words', () => {
  const host = (
    status: CustomHostname['status'],
    ssl: CustomHostname['ssl']['status'],
  ): CustomHostname => ({
    id: '1',
    hostname: 'a.com',
    status,
    ssl: { status: ssl, txt_records: [], errors: [] },
    ownership: null,
    errors: [],
  });

  it.each([
    ['pending', 'initializing', 'WAITING_DNS'],
    ['pending', 'pending_validation', 'WAITING_DNS'],
    ['pending', 'pending_issuance', 'CHECKING'],
    ['active', 'pending_validation', 'CHECKING'],
    ['active', 'pending_deployment', 'CHECKING'],
    ['pending', 'active', 'CHECKING'],
    ['active', 'active', 'LIVE'],
    ['blocked', 'active', 'NEEDS_ATTENTION'],
    ['moved', 'active', 'NEEDS_ATTENTION'],
    ['deleted', 'active', 'NEEDS_ATTENTION'],
    ['pending_deletion', 'active', 'NEEDS_ATTENTION'],
    ['active', 'validation_timed_out', 'NEEDS_ATTENTION'],
    ['active', 'issuance_timed_out', 'NEEDS_ATTENTION'],
    ['active', 'deployment_timed_out', 'NEEDS_ATTENTION'],
    ['active', 'expired', 'NEEDS_ATTENTION'],
    ['active', 'deleted', 'NEEDS_ATTENTION'],
  ] as const)('[BE-CFH-007] %s + ssl %s reads %s', (status, ssl, shown) => {
    const state = stateOf(host(status, ssl));
    expect(state.status).toBe(shown);
    expect(state.reason === null).toBe(shown !== 'NEEDS_ATTENTION');
  });
});
