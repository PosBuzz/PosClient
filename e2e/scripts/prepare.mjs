import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse } from "dotenv";
import pg from "pg";

const e2e = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(e2e, "..");
const env = { ...process.env, ...parse(readFileSync(resolve(e2e, ".env.e2e"))) };
const db = new URL(env.DATABASE_URL);
if (db.hostname !== "localhost" || db.port !== "55433" || db.pathname !== "/posbuzz_e2e_test" || env.NODE_ENV !== "test") throw new Error("Refusing to prepare a non-E2E database");
// A new stack has a fresh throttle; clear only this harness's old reservations and lock.
rmSync(resolve(e2e, '.cache/login-budget.json'), {force: true});
rmSync(resolve(e2e, '.cache/login-budget.json.lock'), {force: true});
const run = (command, args, cwd, extra = {}) => execFileSync(command, args, {cwd, env:{...env,...extra},stdio:"inherit"});
run("docker", ["compose", "-f", "docker-compose.e2e.yml", "up", "-d", "--wait"], root);
// The database is reset below, so ids start again at 1; queue jobs are named by id (`sale.created:1`) and BullMQ keeps finished ones for a day,
// which would swallow the new events as duplicates. Start every run with an empty queue Redis.
run("docker", ["compose", "-f", "docker-compose.e2e.yml", "exec", "-T", "redis", "redis-cli", "flushall"], root);
for (const app of ["backend", "consumer", "admin", "storefront"]) {
  const cwd = resolve(root, app);
  if (process.argv.includes("--install")) run("npm", ["ci"], cwd);
  if (app === "backend") {
    run("npx", ["prisma", "generate"], cwd);
    run("npx", ["prisma", "migrate", "reset", "--force", "--skip-seed"], cwd);
    run("npx", ["tsx", "prisma/seed.ts"], cwd);
  }
  // The storefront reads STORE_API_URL and the secret at request time; its build needs no API
  run("npm", ["run", "build"], cwd, {VITE_API_BASE_URL:"http://localhost:8000/api/v1"});
}

// Two-step login (Step 2c): the seeded Admin accounts must not stop at a code step in the journeys that log in as them.
// That is switched off here, in the test database only: shop Admins are not forced and the seeded user's own switch is off.
// (The seeded super-admin has no switch; its email is unconfirmed, so it is not challenged either. J22 uses its own accounts.)
const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
try {
  await client.query("UPDATE security_settings SET force_admin_two_factor = false WHERE id = 1");
  await client.query("UPDATE users SET two_factor_enabled = false");
} finally {
  await client.end();
}
