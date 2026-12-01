import { defineConfig, devices } from "@playwright/test";
import { stackEnv } from "./support/env";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: true,
  timeout: 90000,
  expect: {timeout:15000},
  reporter: [["list"], ["html", {open:"never"}]],
  use: {
    ...devices["Desktop Chrome"],
    trace:"retain-on-failure",video:"retain-on-failure",screenshot:"only-on-failure",
    timezoneId:"Asia/Dhaka",locale:"en-US",
  },
  projects: [{name:"chromium"}],
  webServer: [
    // Step 6: the SSLCommerz and bKash mocks (hosted pages, IPN, refunds); the API is pointed at them below
    {command:"npx tsx test/payment-mocks/run.ts 58801 58802",cwd:"../backend",wait:{stdout:/Payment mocks ready/},reuseExistingServer:false,timeout:60000,gracefulShutdown:{signal:"SIGTERM",timeout:10000}},
    {command:"npm run start:prod --prefix ../backend",url:"http://localhost:8000/api/v1/health",reuseExistingServer:false,timeout:120000,env:{...stackEnv,SSLCOMMERZ_SANDBOX_URL:"http://127.0.0.1:58801",BKASH_SANDBOX_URL:"http://127.0.0.1:58802",PUBLIC_API_URL:"http://localhost:8000"}},
    // Step 1d: the background worker, started from the same built backend with Redis switched on for it alone (the API keeps REDIS_ENABLED=false).
    {command:"npm run start:worker --prefix ../backend",wait:{stdout:/Worker .* is running/},reuseExistingServer:false,timeout:120000,gracefulShutdown:{signal:"SIGTERM",timeout:30000},env:{...stackEnv,REDIS_ENABLED:"true",REDIS_HOST:"localhost",REDIS_PORT:"56380",REDIS_PREFIX:"posbuzz_e2e",WORKER_NOOP_PROCESSORS:"true",OUTBOX_RELAY_POLL_MS:"200"}},
    // Step 6: the SSLCommerz and bKash mocks (unusual ports); the backend reaches them through SSLCOMMERZ_SANDBOX_URL and BKASH_SANDBOX_URL in .env.e2e
    {command:"npx tsx test/payment-mocks/run.ts 3911 3912",cwd:"../backend",wait:{stdout:/Payment mocks ready/},reuseExistingServer:false,timeout:60000,gracefulShutdown:{signal:"SIGTERM",timeout:10000}},
    {command:"npm run preview --prefix ../consumer -- --host 0.0.0.0",url:"http://localhost:3000",reuseExistingServer:false,timeout:120000},
    {command:"npm run preview --prefix ../admin -- --host 0.0.0.0",url:"http://localhost:3001",reuseExistingServer:false,timeout:120000},
    // Step 5c-2: the shops' public website, built by prepare.mjs. The shared secret is the backend's development one (the API runs with NODE_ENV=test).
    {command:"npm run start --prefix ../storefront",url:"http://localhost:3003/api/health",reuseExistingServer:false,timeout:120000,env:{STORE_API_URL:"http://localhost:8000",STORE_INTERNAL_SECRET:"dev-store-internal-secret-not-for-production"}},
  ],
});
