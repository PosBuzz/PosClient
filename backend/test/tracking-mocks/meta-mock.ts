import { listen, send } from '../payment-mocks/http-util';

/**
 * A stand-in for Meta's Graph API `POST /<pixel>/events`, for tests, local QA and the Playwright journey (the real service
 * is never called). It checks what the real one would: a token in the body and events with a name, a time and an id.
 * `GET /__mock/events` lists what was received; `POST /__mock/fail` makes the next calls fail; a token containing
 * `REVOKED` is refused with Meta's code 190.
 */
export interface ReceivedEvents {
  pixelId: string;
  accessToken: string;
  testEventCode: string | null;
  url: string;
  events: Array<Record<string, any>>;
}

export async function startMetaMock(options: { port?: number } = {}) {
  const received: ReceivedEvents[] = [];
  const state = { failNext: 0, failStatus: 500, calls: 0 };
  const server = await listen((req, res, { url, json }) => {
    if (url.pathname === '/__mock/events') {
      return send(res, 200, received);
    }
    if (url.pathname === '/__mock/reset') {
      received.length = 0;
      state.failNext = 0;
      state.calls = 0;
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/__mock/fail') {
      state.failNext = Number(json.count ?? 1);
      state.failStatus = Number(json.status ?? 500);
      return send(res, 200, { ok: true });
    }
    const match = /^\/(\d{5,20})\/events$/.exec(url.pathname);
    if (req.method !== 'POST' || !match) {
      return send(res, 404, { error: { message: 'Unknown path', code: 803 } });
    }
    state.calls += 1;
    if (state.failNext > 0) {
      state.failNext -= 1;
      return send(res, state.failStatus, {
        error: { message: 'Temporary problem', code: 2, is_transient: true },
      });
    }
    const token =
      typeof json.access_token === 'string' ? json.access_token : '';
    if (!token || token.includes('REVOKED')) {
      return send(res, 400, {
        error: { message: `Invalid OAuth access token ${token}`, code: 190 },
      });
    }
    const events = Array.isArray(json.data)
      ? (json.data as Array<Record<string, any>>)
      : [];
    const bad = events.some(
      (e) => !e.event_name || !e.event_time || !e.event_id,
    );
    if (!events.length || bad) {
      return send(res, 400, {
        error: { message: 'Invalid parameter', code: 100 },
      });
    }
    received.push({
      pixelId: match[1],
      accessToken: token,
      testEventCode:
        typeof json.test_event_code === 'string' ? json.test_event_code : null,
      url: url.pathname + url.search,
      events,
    });
    return send(res, 200, { events_received: events.length });
  }, options.port ?? 0);
  return { ...server, received, state };
}
