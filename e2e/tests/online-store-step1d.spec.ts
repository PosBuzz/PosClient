import pg from 'pg';
import { test, expect } from '../support/fixtures';
import { API, stackEnv } from '../support/env';

// Online Store step 1d: the background worker runs next to the API (Playwright starts it from the built backend with
// Redis switched on for it alone). The API keeps REDIS_ENABLED=false, so these tests only watch the outbox from the database.
// The other journeys prove the API still behaves as before with the worker running.

const STAMP = Date.now();

/** The only writer in this suite: it plays the part of a business transaction that recorded an outbox event. */
async function recordEvent(key: string) {
  const client = new pg.Client({ connectionString: stackEnv.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT id FROM consumers WHERE subdomain = 'consumer1'");
    await client.query(
      `INSERT INTO outbox_events (consumer_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key)
       VALUES ($1, 'sale.created', 'sale', '1', '{"sale_id":1,"branch_id":1,"customer_id":null,"is_online_order":false}'::jsonb, $2)`,
      [rows[0].id, key],
    );
  } finally {
    await client.end();
  }
}

test('[E2E-J21] an outbox event is published by the worker while the API runs with Redis switched off', async ({ db, request }) => {
  const key = `sale.created:e2e-${STAMP}`;
  await recordEvent(key);
  await expect
    .poll(async () => (await db.rows("SELECT status, attempts FROM outbox_events WHERE idempotency_key = $1", [key]))[0], { timeout: 20000 })
    .toEqual({ status: 'PUBLISHED', attempts: 1 });
  const row = (await db.rows('SELECT published_at, last_error FROM outbox_events WHERE idempotency_key = $1', [key]))[0];
  expect(row.published_at).not.toBeNull();
  expect(row.last_error).toBeNull();

  const health = await (await request.get(`${API}/health`)).json();
  expect(health.services.redis.status).toBe('disabled');
  expect(health.services.queue).toEqual({ status: 'disabled', workers: 0 });
});
