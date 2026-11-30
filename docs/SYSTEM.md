# PosBuzz: system overview

The one summary document for people and AI agents. Last updated 2026-10-16.
How to operate the server day to day (log in, deploy/rollback, logs, restore, rotate secrets, troubleshooting): [`docs/OPERATIONS.md`](OPERATIONS.md).
File-level detail of the deploy, backup and alert setup: [`deploy/README.md`](../deploy/README.md).
User manuals (both available from the super-admin User Manuals page): [`docs/manual/README.md`](manual/README.md).
Other references: [`SECURITY-NOTES.md`](SECURITY-NOTES.md), [`contracts/README.md`](../contracts/README.md),
[`PRINTING_SETUP.md`](PRINTING_SETUP.md), [`docs/account-data-imports.md`](account-data-imports.md).

The long test-plan documents (phases P0–X4, the decision log D-001…D-075, the known-issue log KI-001…KI-112)
were removed on 2026-10-16 and summarised here. Full text is in git: `git show 840c2b3:docs/testing/<file>`
(and `…:backend/docs/testing/`, `…:consumer/docs/testing/`, `…:admin/docs/testing/`).

## 1. What it is

A multi-tenant point-of-sale system for shops in Bangladesh (currency BDT; business time zone `Asia/Dhaka`).

| Path | What | Stack |
|---|---|---|
| `backend/` | REST API under `/api/v1` (auth, sales, inventory, reports, billing, product audit, CMS) | NestJS 11, Prisma 6, PostgreSQL 17, Node 22 |
| `consumer/` | The POS app shops use (PWA, works offline for the shell) | React, Vite, vite-plugin-pwa, Vitest |
| `admin/` | Super-admin console | React, Vite, antd, Vitest |
| `portfolio/` | Marketing/SEO site with CMS content from the backend | Next.js |
| `contracts/` | Shared response-type fixtures that backend AND frontends must satisfy | JSON + generator script |
| `e2e/` | Full-stack Playwright journeys J0–J22 against `docker-compose.e2e.yml` (it includes the Mailpit mail catcher) | Playwright |
| `PrintingFromWebToPOSPrinter/` | Windows print agent the consumer app calls (not tested here) | C# |
| `ai-service/` | Description generator (FastAPI). **Not deployed.** | Python |
| `deploy/`, `.github/workflows/`, `scripts/` | Deploy files, CI/CD, repo guard scripts | bash, YAML, Node |

Backend modules (`backend/src`): `auth`, `consumer` (shop-facing domain: sales, inventory, returns, payments…),
`admin` (super-admin domain), `portfolio` (CMS), `product-audit`, `rabbitmq`, `ai-services`, `config`, `prisma`, `common`,
`queue` (BullMQ producer side), `outbox` (transactional outbox), `worker` (the background worker process; D-082).
Redis and RabbitMQ are **optional and off by default** (`REDIS_ENABLED`, `RABBITMQ_ENABLED`) and are not deployed.
`FASTAPI_URL` is still required by the config schema even though the AI service is not deployed.

## 2. Environments

| | Production | Staging |
|---|---|---|
| Domains | `posbuzz.xyz` (app), `admin.`, `api.`, `portfolio.` | `posbuzz.cloud`, same prefixes |
| Git branch | `main` | `staging` |
| Server dir / Docker project | `/opt/posbuzz`, `posclient` | `/opt/posbuzz-staging`, `posclient-stg` |
| Local ports (127.0.0.1) | 3000 app, 3001 admin, 3002 portfolio, 8000 api | 4000, 4001, 4002, 4800 |
| Database | volume `posclient_postgres_data` (the real data) | `posclient_stg_postgres_data` (copy of production on demand) |

One Hostinger VPS (`195.35.45.101`, Mumbai, Ubuntu 24.04) hosts both. Cloudflare is in front (SSL mode Full, Always Use
HTTPS, one Free rate-limit rule per zone on `POST …/auth/login*`, 10 per 10 s). Host nginx (`deploy/nginx/posbuzz.conf`) routes by
hostname and sets HSTS plus a CSP (enforced low-risk subset, full policy in report-only). `posbuzz.com` has no DNS record yet.
Nothing else is reachable from outside: UFW allows only 22222 (SSH, key only), 80 and 443; fail2ban watches SSH.
Secrets live only on the server (`/opt/posbuzz*/env/`); GitHub holds just the `DEPLOY_*` secrets.

## 3. Branch flow, CI and deploy

1. Branch from `staging`, open a PR **into `staging`**. CI runs on the PR.
2. Merge → CI on `staging` → **Deploy** workflow builds images (GHCR), deploys **staging**, health-checks, smoke-tests.
3. Test on staging (refresh its data from production any time: Actions → *Refresh staging data*; staging's own data is
   snapshotted first, last 3 kept).
4. PR **`staging` → `main`**, merge → CI on `main` → Deploy ships **production** the same way.
Hotfix: PR into `main`, then merge `main` back into `staging`. Branch protection is intentionally **not** used (GitHub plan, D-065),
so "staging first" is a convention. Deploy refuses a commit without a green `All checks` or one not on the matching branch.
Only apps whose files changed since the last deploy of that branch are rebuilt; the rest are re-tagged. A failed health check rolls
the stack back to its last good commit (images only, not migrations); a dump is taken before every deploy (last 5).

CI (`.github/workflows/ci.yml`, `All checks` is the single aggregator): lint+typecheck, production dependency audit for
backend/consumer/admin/portfolio (high+ fails), PR dependency review, builds and Docker builds, backend unit /
integration+e2e / optional-infra, consumer and admin tests, contracts, Playwright e2e, secret scan (gitleaks, new commits
only), tests-required (PRs), coverage ratchets, consumer and backend-unit mutation. `nightly.yml` (domain mutation) is disabled (2026-11-07, Actions minutes budget); re-enable with `gh workflow enable Nightly`.
`cancel-on-close.yml` cancels a PR's CI when the PR closes; pushing again cancels the older run. The Actions budget has run out
once (2026-10-14): do not push repeatedly while CI runs, and keep throwaway branches with temporary triggers short-lived.

## 4. Testing: how it is built

Goal: a change in one place that breaks behavior elsewhere (a report, another screen) makes CI go red before merge.

| Layer | Where | Command |
|---|---|---|
| Backend unit (no I/O) | `backend/src/**/*.spec.ts` | `npm test` (1105 tests, 98 suites) |
| Backend integration (real Postgres; queue and outbox specs also a real Redis) | `backend/test/integration/**/*.int-spec.ts` | `npm run test:int` (needs `docker compose -f docker-compose.test.yml up -d --wait`; set `TEST_DATABASE_URL=postgresql://test:test@127.0.0.1:55432/posbuzz_test?schema=public` and `TEST_REDIS_URL=redis://127.0.0.1:56379` to use those containers, otherwise throwaway ones start through testcontainers) |
| Backend HTTP e2e | `backend/test/e2e/**/*.e2e-spec.ts` | `npm run test:e2e` |
| Consumer / admin unit + page flows (jsdom + MSW) | `src/**/*.test.ts(x)`, `__tests__/*.flow.test.tsx` | `npm test` (consumer: 627 tests), `npm run typecheck`, `npm run lint:check` |
| Cross-layer contracts | `contracts/` | regenerate with `UPDATE_CONTRACTS=1`, review the diff |
| Full stack | `e2e/` (Playwright) | login is throttled to 5/min; the budget persists in `e2e/.cache`; never change the production throttle |
| Mutation | consumer: `npm run test:mutation -- <src file>` (one target per run); backend unit: `npm run test:mutation:unit`; domain: nightly only | |

Conventions: every test title starts with a stable ID (`[BE-SALE-004]`, `[CO-CALC-012]`, `[AD-AUTH-002]`, `[X-ERR-010]`, `[E2E-J1]`),
never reused. Tests must set `TZ` explicitly (the process time zone comes from `BUSINESS_TIMEZONE`, D-004); a timezone check runs
the report and product-audit suites in Dhaka and New York. Every backend service method must have tagged tests (service-coverage
guarantee, `backend/test/service-coverage/`). The integration suite checks the SQL invariants (INV-01…14, INV-20 and INV-23) after every test.
Prisma schema and migrations are checked for an empty `migrate diff`, and a destructive-migration guard compares migrations with `origin/main`.

**Rules (do not break):**
- Never lower an assertion, coverage floor or mutation threshold to make something pass: fix the code or add tests.
- A confirmed defect found while testing is fixed now with a normal passing regression test. No `it.failing`, `skip` or similar markers.
- Domain mutation is nightly-only, but the Nightly workflow is disabled since 2026-11-07 (Actions minutes), so it does not run until re-enabled: a seventh of the files per night (`STRYKER_ROTATION=d/7`) plus recently changed files, split into shards,
  judged by the ratchet `scripts/mutation-tier-gate.mjs --baseline backend/test/service-coverage/mutation-baseline.json`.
  A shard stops itself at 5h, caches its partial results for the next run and reports nothing that night (it leaves a `budget-hit` marker).
  A `full_domain` run judges the strict Tier A/B floors only when no shard stopped; otherwise it falls back to the ratchet and warns.
- Mutation and e2e jobs are expensive. Keep CI runs few.

**Error contract** (every non-2xx JSON from `/api/v1/**`): `{ statusCode, message, error }` with `message` a readable string
(capital letter, ≤200 chars, no field paths, enum names, Prisma/SQL text or stack frames), status matching the cause (400/401/403/404/409),
generic 500 bodies, stable wording for messages the UI depends on. A request whose `Origin` is not on the CORS allow-list gets `403 { message: "Origin not allowed." }` (allowed: the exact entries and one-label wildcards such as `https://*.posbuzz.xyz` in `CORS_ORIGINS`; requests without an Origin header are unaffected). Validation adds `errors: [{ field, message }]`. On the client,
`getErrorMessage(error, fallback)` (`consumer|admin/src/utils/api-error.ts`) is the only place errors become text; a `catch` that
returns 500 must first pass client errors through `isClientError`. Enforced by `scripts/check-masked-errors.mjs` and the X-ERR tests.

## 5. Standing decisions (condensed from the old log)

- **Time:** business days use `BUSINESS_TIMEZONE` (default `Asia/Dhaka`, D-004); the product-audit period uses UTC days (D-073).
- **Policy:** no license restrictions (D-017); vulnerability gate is high/critical on production dependencies. As of 2026-10-15 every app audits at 0 findings
  (Jest 30; overrides for `qs` under Stryker and `js-yaml` under the Jest coverage tooling, see `deploy/README.md`).
- **Characterizations kept** (confirm intent before changing): sales never split a line across batches; settling a due sale later earns no reward
  points; a return item without a batch does not restock; a batch created without payments counts as fully paid (D-040).
- **Returns on a sale with a due** (2026-11-02): the returned value first cancels what the customer still owes; only the rest is paid out. The cancelled
  part is stored in `returns.due_reduction` and lowers the sale's `total_amount` (invariant INV-05 adds it back: total + cancelled due = subtotal - discount + tax + shipping).
  The business report restores original invoice totals by adding cancelled due back before reporting sales. Full returned value
  (refunds + exchanges + cancelled due) reduces sales in the return period; shipping returns reduce shipping margin rather than product Net Sales.
  Due and payment-status figures on period invoices are measured at period end. Store-credit refunds do not reduce cash/digital collections.
  Partner charges follow ledger posting dates, including corrections. Net Operating Result deducts returned value, partner charges and
  operational expenses, but excludes product costs and tax payments; it is not net profit. Net Cash Collections excludes opening cash,
  inventory payments and operational expenses. See [the business report audit](business-report-audit.md) for formulas and validation.
- **Branch protection not used** (D-065). Tracked deployment credentials were removed from git and history on 2026-10-15 (D-067 superseded).
- **Inventory valuation (2026-11-07):** View Inventory values physical stock (including reserved stock) at batch cost, with a total and branch breakdown independent of pagination/search/category filters. Inventory exports include the value of exported batches and branch totals; long cells wrap and paginate.
- **Bulk import:** off unless the backend env has `IMPORT_ENABLED=true` (restart to apply); the API refuses it while off. The import buttons are hidden unless the consumer build sets `VITE_IMPORT_ENABLED=true` (turn both on together). Exports of products, customers and inventory are always available as PDF; the Excel option is commented out in `consumer/src/components/ExportButton.tsx` (the backend still serves `format=xlsx`).
- **Barcode labels (2026-11-07):** standalone labels print in-browser with physical millimetre sizing, roll/sheet pagination, custom gaps/margins, content switches and validated formats. The Windows agent no longer serves label endpoints/settings; receipt barcodes remain. `PrintingFromWebToPOSPrinter/build-distribution.sh` builds the Windows .NET Framework executable with the .NET SDK and refreshes both ZIP copies.
- **Print server download:** the consumer app serves the Windows installer at `/print-server/PosBuzz-Print-Server.zip` (shown as Download Print Server on Receipt Settings). After rebuilding `PrintingFromWebToPOSPrinter`, copy `Distribution/PosBuzz-Print-Server.zip` to `consumer/public/print-server/`; a consumer test fails if the two differ.
- **Brand images (2026-10-24):** a shop uploads a full logo (`consumers.logo`) and optionally a square app icon (`consumers.logo_icon`) on the
  Profile page, which explains what each needs and previews both. Both are stored once as Cloudinary originals; each place asks Cloudinary for its own
  variant by inserting a transformation into the URL (`consumer/src/utils/brand-image.ts`, `backend/src/common/utils/cloudinary-image.util.ts`).
  Sidebar/POS headers use the icon, else the logo, trimmed and sized at 2x; every PDF fetches the logo trimmed as PNG (pdfkit reads PNG/JPEG only) and
  falls back to the original if that fails. The print server's own receipt logo (a local file) is fitted into 50 x 25 mm without stretching.
- **Delivery:** CD to the VPS from GHCR images, staging then production by branch (D-074, D-075).
- **Delivery partners (D-076, 2026-10-22):** online orders link to a partner record (`delivery_partners`), with cash to collect, a delivery
  (or return) charge and a COD fee per order. The partner ledger (`delivery_partner_transactions`) is append-only: a change posts a correcting
  row, and a partner's balance is the sum of its rows (> 0 means the partner owes the shop). An order's rows are derived from its status and
  amounts by `syncPartnerOrder`, so status edits, partner moves, deletes and restores post only the difference. Marking an order delivered
  records the collected cash as a customer payment with the system-only method `DELIVERY_PARTNER`, so the customer's due clears then; the
  business report counts it as collected but not as cash or digital money (`delivery_partner_collected`). Payouts and payments to a partner
  are `delivery_partner_settlements`; one can settle chosen orders (which then lock until the payout is voided) and write off the gap as an
  adjustment. In the business report (all-branches view only, since payouts have no branch) payouts received count as real money
  collected, cash ones also as drawer cash, and payments to partners come off both; a voided payout drops out. The migration turned existing free-text partner names into
  partners per shop (case-insensitive) without inventing balances for old orders. These endpoints use the `sales` permission.
- **Stock rules (D-077, 2026-11-14):** *Sellable* stock is quantity minus reserved, leaving out expired batches (expired = expiry date before today
  in UTC; a batch expiring today still sells). Sales, quotation conversion, exchanges and the POS lookups never use expired batches. A sale
  line with no named batch takes the oldest sellable batches first (FIFO) and may span several; it stays **one** `sale_items` row, and
  `sale_item_batches` records which batch supplied how many units and how many were returned. Delete, restore, delivery and returns work from that table
  (older rows were backfilled with their single batch). A return puts units back into the batch they came from: the batch named on the return first,
  then the sale's others in the order the sale took them, each only up to what it supplied; if the return is processed at another branch, a matching
  batch (same number, cost, expiry, vendor) is found or created there. Alerts use `alert_quantity` per variant: 0 or unset means not tracked
  (never flagged); nothing sellable is **out of stock** (`is_out_of_stock`), not low; 1 up to the alert level in any one branch is **low**
  (`is_low_stock`). One helper (`stock-status.util.ts`) serves the inventory list, summary, variant stock, product pages and dashboard.
- **One kind of order per sale (D-078, 2026-11-29):** a sale is never both an online order and a delivery-later sale (they keep separate statuses and stock holds that could disagree). The API refuses both flags with a 400, the POS form hides and clears "Deliver products later" when "This is an Online Order" is ticked, and the database CHECK `sales_not_online_and_delivery_later` (added `NOT VALID`, so rows from before it do not block the migration; Prisma cannot model CHECKs and `migrate diff` ignores them) enforces it for new and updated rows. A pre-existing violating sale cannot be updated (even by cancelling it in the app) until one of its two flags is cleared in SQL: list them per shop with `npm run report:online-delivery-later` in `backend/` (run it before deploying), fix them, then `ALTER TABLE "sales" VALIDATE CONSTRAINT "sales_not_online_and_delivery_later"`. Integration invariant INV-20 checks the same rule.
- **Returns need stock that left (2026-11-29):** a return or exchange against a delivery-later sale is refused (400, "This order hasn't left the shop yet. Cancel the delivery instead of returning it.") until its delivery is Delivered; before that the stock is only reserved, and "returning" it added units that never left (quantity 10, reserved 2, return 2 gave 12 with 2 still reserved). Cancel the delivery to release the hold.

- **Plan features and permission groups (D-079, 2026-11-29):** what a shop can use beyond the basics is a *feature* (`online_store`, `online_store.custom_domains`, `online_store.products`, `online_store.payment_gateways`, `messaging.sms`, `messaging.email`, `messaging.monthly_free_credit`, `campaigns`, `security.two_factor`; the registry is `backend/src/common/features/feature-keys.ts`). A plan has features through `plan_features` (key plus an optional limit; no limit = unlimited) edited in the admin plan editor; a super-admin can also give one shop an override (`consumer_feature_overrides`: on or off, optional limit, optional expiry, reason, who granted it) for trials, add-ons and support exceptions. The effective feature is the unexpired override if there is one (it replaces the plan row, limit included), else the plan's. `FeatureService.has/limit/list` answers it, cached for 60 s in the process (a swappable cache interface; Redis comes later) and cleared on any plan or override change; `@RequireFeature(key)` with `FeatureGuard` (placed between `ClientAuthGuard` and `PermissionsGuard`; a test fails if it is missing) refuses with 403 "Your plan doesn't include <feature>." on every request, so a token issued before a downgrade stops working at once. Permissions now have a group (`module`: POS, ONLINE_STORE, MESSAGING, CAMPAIGNS, SECURITY), a readable label and description, and the feature they need (`permissions.feature_key`); the catalogue is `backend/src/common/features/permission-catalog.ts`, kept equal to the migration by a test. The new dotted keys (`online_store.view`, `messaging.send`, `campaigns.send`, …; there is no `campaigns.approve`) are created by the migration but are on no plan until the super-admin adds them (the development seed puts every feature and permission on `Enterprise`). A role may hold a permission only if the shop's plan includes it (or an override add-on grants its feature) **and** the shop has the feature it needs; the role editor lists only those, `assertWithinPlan` enforces it, and invariant INV-23 checks it. Whenever a shop's plan, a plan's features, or an override changes (or an override expires, swept every 10 minutes), the permissions the shop is no longer entitled to are removed from ALL of its roles in the same transaction; the Admin role receives what it is newly entitled to. This also fixes the old plan-change bug where only the Admin role was reset. Full storefront suspension on downgrade belongs to the Online Store build.

- **Signed image uploads (D-080, 2026-11-29):** the consumer app no longer posts to Cloudinary with an unsigned upload preset (anyone who read the preset out of the bundle could upload to the account). `POST /api/v1/consumer/uploads/signature` takes `{purpose}` (`shop_logo`, `brand_logo` or `product_image`), checks the permission for that purpose (shop logo: `companyProfile`; brand and product pictures: `add_product` or `edit_product`) and returns a signature the browser sends to Cloudinary with the file. The signed fields are the folder `consumers/<consumer_id>/<purpose folder>` (the id always comes from the login, never from the request, so a shop cannot obtain another shop's folder), `allowed_formats` (`jpg,jpeg,png,webp`; no purpose accepts PDFs) and the timestamp. The signature is the SHA-1 hex of the sorted `name=value&…` string with the API secret appended ([Cloudinary: authentication signatures](https://cloudinary.com/documentation/authentication_signatures); the unit tests use Cloudinary's own worked examples), and Cloudinary accepts it for one hour. The 3 MB limit per picture is checked by the app before uploading and reported in the signature response (`max_bytes`); Cloudinary has no per-request size field, so a hand-made upload by a signed-in user is limited by the account's own limit only. Needs `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in the backend env (optional in the schema; without all three the endpoint answers 503 "Image uploads are not set up yet."). Already-stored picture URLs (folder `posbuzz`) keep working; only new uploads use the new folders. Admin and portfolio have no Cloudinary uploads. **Owner actions after deploying:** (1) add the three values to `/opt/posbuzz/env/backend.env` and `/opt/posbuzz-staging/env/backend.env` (the cloud name is `ddluuftiq`, the one already in every picture URL; the key and secret are in the Cloudinary console, Settings → API Keys) and recreate the backend (`docs/OPERATIONS.md`, "Change a setting"); (2) only after (1) works, delete or disable the unsigned upload preset in the Cloudinary console (Settings → Upload → Upload presets). Until then the old app bundles still in browsers keep uploading with the preset. Optionally set the console's maximum upload size for images to 3 MB.
- **Plan feature follow-ups (D-081, 2026-11-29):** (a) a permission may need *any one of* several features (`permissions.alt_feature_keys`): the messaging group works with `messaging.sms` **or** `messaging.email`, a `@RequireFeature(a, b)` route is open with either, and the editors, `assertWithinPlan`, the strip-on-change logic and INV-23 all use the same rule. (b) `security.two_factor.manage` does not exist: every user switches their own two-step login and admins control staff through `users`; a migration removes the permission when no role holds it. (c) A one-off data migration gives a plan named exactly `Enterprise`, if present, every feature with no limit and every non-POS permission, and gives them to the Admin role of each Enterprise shop (not where an unexpired override switched the feature off). It is additive and idempotent, leaves a database without that plan unchanged, and keeps a feature row an operator already set. (d) The admin shop page lists a shop's effective features (plan or override) and lets a super-admin add, edit or remove an override (on or off, limit, expiry, reason).
- **Background worker, queues and transactional outbox (D-082, 2026-11-30; PLAN sections 20.1 to 20.3, Step 1d; local only):** the backend code now has two processes: the **API** (`src/main.ts`, HTTP) and the **worker** (`src/worker.ts`, `WorkerModule`, no HTTP listener; `npm run start:worker`, or `start:worker:dev` to watch). Same codebase and Docker image, different command. The API never runs a processor or the outbox relay (they are providers of `WorkerModule` only; a test asserts the API's module has none); it can add jobs and write outbox rows. Both need **Redis**, which is **off by default**: with `REDIS_ENABLED=false` the API boots and behaves exactly as before, `QueueService.enqueue` throws `QueueUnavailableError`, `/health` shows `queue: {status: "disabled", workers: 0}`, and the worker refuses to start. **Queues** use the plain `bullmq` package (6.x; `@nestjs/bullmq` was not used because it registers processors through decorators at module start, and here the API must be provably processor-free and the worker must drain on SIGTERM under our control) over `ioredis` 5, all keys under `<REDIS_PREFIX>:bull`. The typed registry `src/queue/queue-registry.ts` holds the eleven business queues of PLAN 20.1 (`sms.transactional`, `sms.promotional`, `email.transactional`, `email.campaign`, `campaign.expand`, `automation.evaluate`, `dlr.poll`, `payment.reconcile`, `domain.poll`, `stock-hold.expire`, `webhook.process`) plus two internal ones (`system.maintenance`, `system.dead-letter`), each with its own concurrency, attempts, exponential backoff and retention. **Dead letters:** a job that runs out of attempts (or throws `UnrecoverableError`) stays in its queue's failed set for 14 days and the worker copies a record (queue, job id, reason, data) to `system.dead-letter`, kept 30 days: that queue is the one place to look for lost work. **Idempotent enqueue:** the BullMQ job id is the idempotency key, encoded (`:` becomes `%3A`, an all-digit key gets a `%i` prefix, because BullMQ refuses ids with colons or integer form); adding the same key again while BullMQ still holds the job adds nothing. The authority against duplicates stays the unique key in the database (for example `message_logs.idempotency_key` in later steps). No real processors exist yet; with `WORKER_NOOP_PROCESSORS=true` the worker consumes every business queue with a do-nothing processor so the pipeline can be watched locally and in e2e. **Outbox:** table `outbox_events` (additive migration `20261130000000_outbox_events`: id, consumer_id, event_type, aggregate_type, aggregate_id, payload jsonb, idempotency_key unique, status PENDING/PUBLISHED/FAILED, attempts, available_at, published_at, last_error, created_at; indexes on (status, available_at) and consumer_id). `OutboxService.record(tx, event)` must get the caller's Prisma transaction client (it throws if given the root client), so the event commits or rolls back with the change. The relay (worker only) claims a batch with `FOR UPDATE SKIP LOCKED` inside one transaction, adds each job with `jobId` = idempotency key, marks the rows PUBLISHED, and commits; a worker killed mid-batch rolls back, the rows stay PENDING and are published again without a duplicate job; two relays never take the same row. A failed publish stays PENDING with `available_at` pushed back 1 s, 2 s, 4 s … up to 5 minutes (never given up on: Redis may be down for hours); an event type with no queue is parked as FAILED. A job scheduler on `system.maintenance` (`30 3 * * *`, time zone `Asia/Dhaka`) deletes PUBLISHED rows older than 7 days (PLAN 20.3) in chunks of 5,000; pending and failed rows are never deleted. Event types (`sale.created`, `sale.returned`, `online_order.status_changed`, `customer.created`, `payment.paid`) have typed payloads in `src/outbox/outbox-events.ts` and are mapped to queues there. **They are not recorded by the sales code yet** (TODO Step 3/4: call `outbox.record(tx, …)` inside the existing sale, return, customer and payment transactions, with a rollback test at each call site). The existing Nest `@Cron` schedulers are untouched. **Health:** the public `/health` gains `services.queue` = `{status: disabled|healthy|unhealthy, workers: n}`, where `workers` counts live heartbeat keys (each worker refreshes one every 10 s, 30 s TTL); it never shows a host, port, key or error text, and an unhealthy queue backend makes `status` `degraded`. **Run it locally:** `docker compose -f docker-compose.e2e.yml up -d --wait` (Postgres 55433, Redis 56380), then in `backend/` with `REDIS_ENABLED=true REDIS_HOST=127.0.0.1 REDIS_PORT=56380 WORKER_NOOP_PROCESSORS=true npm run start:worker` after `npm run build`. The e2e stack starts the worker from the built backend (Playwright `webServer`) with Redis on for the worker only; the API there keeps `REDIS_ENABLED=false`. `docker compose -f docker-compose.e2e.yml --profile worker up -d --build worker` runs the worker as a container from the backend image. SIGTERM drains: the relay finishes its batch, running jobs finish (up to `WORKER_SHUTDOWN_TIMEOUT_MS`, default 25 s), then it exits 0. **Not deployed:** no Redis or worker container exists on the VPS, in `deploy/` or in the production compose files; adding them (sizing, persistence, monitoring, a `worker` service in `docker-compose.prod.yml`) is Step 11 and needs the owner's approval. Until then the outbox table stays empty on staging and production.
- **Two-step login by email code (D-083, 2026-11-30; PLAN section 21 and 27.4 Q10a, Steps 2a to 2c):** after the password step, `POST /auth/login-superadmin` and `/auth/login-user` answer `{twoFactorRequired: true, challengeId}` and set **no cookies** when the account is enforced; `POST /auth/2fa/verify {challengeId, code}` sets them. `POST /auth/2fa/resend {challengeId}` waits 60 s between codes (429 with `retryAfterSeconds`) and allows 5 codes an hour. Codes are 6 digits, stored hashed, valid 10 minutes and single use; 5 wrong tries kill the challenge; every wrong code, unknown challenge or other-shop use is the same 401 "The code is wrong or has expired."; verify and resend share the 5 per minute throttle. **Who:** super-admins and shop users on an Admin role are on by default (a platform setting `force_admin_two_factor`, default on, can be turned off by a super-admin with `security`), other users off, and every user can switch their own on or off in Account & Security (password plus a fresh emailed code). **Enforcement needs a confirmed email and a mail provider:** an account is challenged only when it is on, its email was confirmed with a code ("Confirm my email" in Account & Security) and `EMAIL_PROVIDER` is not `none`; until then nobody is locked out. `EMAIL_PROVIDER` is `none` (default, nothing sent, nothing enforced), `resend` (production, `RESEND_API_KEY`) or `smtp` (a local catcher: `SMTP_HOST`/`SMTP_PORT`, never production); the in-memory provider exists for unit and integration tests only and cannot be selected by configuration. **Recovery:** the admin app's **Security** page (permission `security`) forces or frees shop Admins, lists admins whose address bounced and lets a super-admin correct a shop Admin's email (which resets the confirmation and notifies the person), resets another super-admin, resets any shop user by id, and shows an account's security activity (`security_audit_logs`, newest 100). Nobody resets their own super-admin account; the last super-admin is reset on the server with `npm run superadmin:reset-2fa -- --email <address>` (backend folder, needs shell access and `DATABASE_URL`; docs/OPERATIONS.md). **Frontend:** `TwoFactorCodeStep` (code form with a 60 s resend countdown and Back) on both login pages, `TwoFactorSettings` in both Account & Security pages, `/security` in the admin app; `axiosInstance` treats a 401 from verify or resend like a login 401 (shows the server message, no token refresh). **E2E:** J22 uses Mailpit (`docker-compose.e2e.yml`, SMTP 51025, API 58025) and creates its own accounts; `e2e/scripts/prepare.mjs` turns the forced setting and every user's own switch off in the e2e database only, and the seeded super-admin is unconfirmed, so J0 to J21 still sign in with the password alone. A fix that came with the frontend: `GET /admin/security/audit/:type/:id` returned a 500 (the audit id is a BigInt column that JSON cannot carry); it now returns the id as a number (BE-2FA-035).

## 6. Known issues and owner actions

112 defects were logged during the test work: 107 fixed, 1 resolved, 4 accepted by the owner (KI-018 dev dependencies in the PR delta audit,
KI-088 old secrets in history, KI-106 and KI-109 mutation-score items). The old GitHub token, the broad Cloudflare token and the shared admin
password were rotated or revoked on 2026-10-16, and Cloudflare SSL is on Full (strict). Still worth doing when convenient:
- Promote the report-only CSP to enforcing after a staging click-through with the browser console open (HSTS is already 1 year on the frontends).
- Add Telegram to the Healthchecks and UptimeRobot alerts.
- Rotate the GCP API key in `ai-service/.env.example` history and the secrets from the old `k8s/base/secrets.yaml` (KI-088).

Coverage ratchet: CI runs `scripts/coverage-ratchet.mjs` for backend, consumer and admin against `scripts/coverage-baseline.json`. The owner set the floors on
2026-10-16: backend 80, consumer 50, admin 50 (admin branches 45, because they measure 48.6% today). Today's real numbers are higher (backend 100% of the files it
measures, consumer 64.7% lines, admin 62.3%), so a drop of more than 0.5 points below a floor fails CI, and "above the baseline" lines in the CI log are only reminders.
To tighten a floor: run the coverage, then `node scripts/coverage-ratchet.mjs --update`, review, commit. Never lower a floor to make CI pass.

New decisions and defects: record them in the PR description (what, why, how verified) and, if they change how the system works, edit this file.
