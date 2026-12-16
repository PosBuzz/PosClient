# Online Store release checklist (owner)

Do it on **staging first, completely**, then production. Staging has been deployed; checklist items still require verification at release. Detail and commands:
[`docs/OPERATIONS.md`](../OPERATIONS.md) section 8, [`deploy/README.md`](../../deploy/README.md), decisions in [`docs/SYSTEM.md`](../SYSTEM.md) (D-110 to D-132).
Domains (D-141): production **`<shop>.storefront.posbuzz.xyz`**, staging **`<shop>.storefront.posbuzz.cloud`**.
Cloudflare records are **DNS only**; Let's Encrypt wildcard certificates use Cloudflare DNS-01. OPERATIONS 8.4 covers additive preparation.
Staging cutover is complete. DuckDNS staging compatibility was retired at the owner's request; the new address is the only supported staging storefront origin. Production awaits its normal main pipeline; old production routes remain for rollback.

## Current rollout status (2026-12-15)
- Staging new address and `12345`/Message preview verified; temporary staging demo accounts removed.
- Resend xyz verification and both wildcard renewal rehearsals passed; lint and typecheck passed.
- Production next-deploy store settings and repository rollout switch prepared; no production restart or deploy performed. Live messages remain disabled.
- **Production release is on hold by owner decision:** leave the 23 rows unchanged pending review. Before release, resolve the owner's classification of 23 existing dual-flagged sales (14 delivered, 8 pending, 1 cancelled). Do not silently clear either flag.
- No public website migration from posbuzz.com is needed; existing nginx stubs and registration were retained.

## 0. Decide and buy
- [x] Domains decided (D-141): `*.storefront.posbuzz.xyz` and `*.storefront.posbuzz.cloud`; no purchase needed.
- [ ] `free -m` on the server: each enabled stack adds up to about 1.7 GB (redis 384 MB, worker 768 MB, storefront 512 MB limits).
- [x] Decided (D-143 reverses D-136; D-137): the **Enterprise plan has custom domains** (production infrastructure set up 2026-12-16, see item 8 and OPERATIONS 8.5), and there are **no email top-up packs** and no email price at launch.
- [ ] Set **Campaign emails per month** on every plan that has Email messaging (plan editor, feature "Monthly email allowance"). A plan with the feature on and the number blank is unlimited. **Decided 2026-12-14 (D-139):** small plan **500**, middle plan **2,000**, large plan **10,000** campaign emails a month, **Enterprise unlimited (blank)**. These are limits, not prices; set them in the plan editor at release (no code or migration does it).

## 1. BEFORE the merge into staging / main (the migrations run when the new backend starts)
For `stg` first, then `prod`:
- [ ] `sudo posbuzz-ctl snapshot <env>`.
- [ ] `sudo posbuzz-ctl psql <env>`, then both queries must return **no rows**:
  `SELECT id, quantity, reserved_quantity FROM inventory_batches WHERE reserved_quantity < 0 OR reserved_quantity > quantity;`
  `SELECT id, consumer_id, sale_number FROM sales WHERE is_online_order AND is_delivery_later;`
- [ ] **Cloudinary must exist in `env/backend.env` before the merge** (picture uploads in the existing POS stop with 503 otherwise):
  `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
- [ ] Migrations in this branch (all additive; `20261230100000_email_automations` drops and re-adds one CHECK constraint, no data change). Destructive-migration guard is green.
- [ ] Optional read-only audit of roles and plans that already break the permission rules (D-130):
  `cd backend && DATABASE_URL=... npx tsx prisma/audit-permission-dependencies.ts` (changes nothing; run it against a copy or the staging data).

## 2. Server environment (never in git; one set per environment, staging and production never share a secret)
Templates: `deploy/env-templates/store.backend.env.example`, `store.stack.env.example`.
`env/backend.env` (backend AND worker):
| Variable | Value |
|---|---|
| `STORE_BASE_DOMAIN` | production `storefront.posbuzz.xyz`; staging `storefront.posbuzz.cloud` (existing stacks: only at cutover) |
| `STORE_INTERNAL_SECRET` | `openssl rand -hex 32`, the same value in `env/stack.env` |
| `PAYMENT_ENCRYPTION_KEY` | `openssl rand -base64 32`. **Keep a copy in the password manager**: losing it means every shop retypes its gateway keys. Never copy production's to staging |
| `PUBLIC_API_URL` | `https://api.posbuzz.xyz` (staging `https://api.posbuzz.cloud`), no `/api/v1` |
| `STOREFRONT_INTERNAL_URL` | `http://storefront:3000` |
| `STORE_PLATFORM_DOMAINS` | `posbuzz.xyz,posbuzz.cloud,posbuzz.com,posbuzz.duckdns.org` (names no shop may connect; `posbuzz.com` and `posbuzz.duckdns.org` are also built in) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | from the Cloudinary console (see 1); the same three keys on both servers, values only on the server |
| `INVOICE_BASE_URL`, `SHORT_LINK_BASE_URL` | the API address if not set yet (D-087, D-094) |
| `REDIS_ENABLED`, `REDIS_HOST`, `REDIS_PORT`, `REDIS_PREFIX` | `true`, `redis`, `6379`, `posbuzz` once `WORKER_ENABLED=true`; keep `false` while there is no worker |
| `CF_HOSTNAMES_PROVIDER` | `none` (default). `cloudflare` only after 4.5, with `CF_API_TOKEN` (Custom Hostnames: Edit on the website zone only) and `CF_ZONE_ID`; optional `STORE_CNAME_TARGET` |
| `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM`, optional `EMAIL_REPLY_TO` | production only. `RESEND_API_KEY` is a **sending-only** key (created in Resend with the "Sending access" permission, for the verified domain `posbuzz.xyz`), never a full-access key. `EMAIL_FROM` = `PosBuzz <store@posbuzz.xyz>` after a separately scheduled email switch. Verify all Resend records and `_dmarc.posbuzz.xyz` first; preserve the old domain and sender until then. The Resend webhook points at `<PUBLIC_API_URL>/api/v1/webhooks/resend` |
| `SMS_PROVIDER=mimsms`, `MIMSMS_USERNAME`, `MIMSMS_API_KEY` | production only, after MiMSMS whitelists the server's outbound IP (D-085; enforcement not confirmed, the first real call worked from another IP). The sender name is **not** an env var: it is a sender ID assigned in the super-admin app, and must match one registered at MiMSMS exactly, spaces included |
| `EMAIL_CAMPAIGN_MAX_PER_HOUR` (2000), `EMAIL_CAMPAIGN_BATCH` (50), `SMS_PROVIDER_RATE_PER_SECOND`, `SMS_LOG_RETENTION_MONTHS` (13), `OUTBOX_RELAY_*`, `WORKER_SHUTDOWN_TIMEOUT_MS` | optional; defaults are fine |
| `TURNSTILE_SECRET_KEY` | **leave unset** (the storefront has no widget; a set key rejects every order) |
| `META_GRAPH_URL` | leave unset |
**Staging sends nothing:** use D-140 capture providers with `STAGING_MODE=true` (and optional fixed code), or both providers `none`. A data refresh copies real customers into staging.

`env/stack.env`: `STORE_INTERNAL_SECRET` (same value), `WORKER_ENABLED=true`, `STOREFRONT_ENABLED=true`, `PORT_STOREFRONT` (production 3003, **staging 4003**),
`STORE_API_URL=http://backend:8000`, `STOREFRONT_CLIENT_IP_HEADER=x-real-ip`, `STOREFRONT_NOINDEX=true` on staging, `STOREFRONT_ORDERS_ENABLED=true`.
After editing an env file recreate the container (`restart` does not read it; command in OPERATIONS section 3, "Change a setting").

## 3. Order of deployment
1. [ ] Section 1 done on staging. Merge the PR into `staging`; the deploy applies the migrations. Watch the Deploy run (rolls back images, not migrations).
2. [ ] Section 2 on staging, then 4 on staging, then GitHub variable `STOREFRONT_ENVIRONMENTS=staging` and re-run *Deploy* for staging (storefront, redis, worker start after the apps).
3. [ ] Test on staging (section 6). Fix forward.
4. [ ] Section 1 and 2 on production, **then** PR `staging` into `main`. Variable `STOREFRONT_ENVIRONMENTS=staging production`.

## 4. Cloudflare, DNS, nginx
1. [ ] Scoped DNS token (`Zone:DNS:Edit` + `Zone:Read`, only posbuzz.xyz and posbuzz.cloud) at `/etc/posbuzz/cloudflare.ini`, root:root 600; directory 700.
2. [ ] Issue `posbuzz-storefront-cloud` and `posbuzz-storefront-xyz` with `deploy/ops/cloudflare-wildcard-cert.sh`; rehearsal `renew-test all`; certbot timer active.
3. [ ] DNS-only `A storefront` + `A *.storefront` in both zones -> `195.35.45.101`, TTL 300. Existing wildcard and mail records unchanged.
4. [ ] Back up nginx; install the additive store config; `nginx -t` then graceful reload. Probe new and old hosts per OPERATIONS 8.4. Old production blocks/certificates remain; DuckDNS staging blocks are retired.
5. [ ] Copy `deploy/ops/health-check.sh` and `deploy/ops/posbuzz-ctl.sh` to `/usr/local/sbin/` if needed.
6. [ ] Resend `posbuzz.xyz` verified with all its returned DNS records, plus monitor-only DMARC. Do not switch the server sender during preparation.
7. [ ] Separate cutover: snapshot, inspect hostname/URL rows, migrate free addresses, change base domain, recreate services, clear caches, verify, then retire old store blocks and DuckDNS lineages/token. Keep the shared certbot timer and posbuzz.com apex/www public-site blocks.
8. [x] Custom domains for Enterprise (D-143, D-145): staging tested with a real domain on 2026-12-15. Production: Cloudflare for SaaS on `posbuzz.xyz`, fallback origin `fallback.posbuzz.xyz`, `customers.storefront.posbuzz.xyz`, a zone-limited token and `CF_*` in production `backend.env` are done (2026-12-16). **Still to do once the release with `/public/store-host/known` is on both stacks:** install the catch-all (OPERATIONS 8.5 step 5), then connect one real domain end to end (Check now, Live, open it).

## 5. Gateways, SMS, email (with each shop that owns a merchant account)
- [ ] SSLCommerz: ask them to register the **server's outbound IP** (`curl -4 https://ifconfig.me` on the server) for the shop's store ID (refunds are refused otherwise). bKash may ask the same.
- [ ] Notification (IPN) addresses: the shop copies it from POS -> Online Store -> Payments and sends it to the support of aamarPay, bKash, ShurjoPay and PayStation. SSLCommerz and PortWallet get it with each payment. "Make a new address" kills the old one. bKash then sends an Amazon SNS confirmation that the server answers itself. Needs `PUBLIC_API_URL` correct.
- [ ] **Pilot: one real 10 taka order per gateway before shops are told**: Live keys, "Test connection", On, order, check it turns Paid once, the money is in the gateway panel, the payment window shows the checks, refund (from PosBuzz for SSLCommerz, bKash, PortWallet; in the gateway panel for the others). None has been tried with a real merchant account.
- [ ] SMS: a test SMS to the owner's phone; email: a campaign test send and an order message to the owner's address.

## 6. Check after each deploy
- [ ] `sudo posbuzz-ctl status`: every container `(healthy)`; the API `/health` shows the queue with one worker.
- [ ] A shop's free address opens; publishing a product shows on the site; a test order arrives in POS -> Online Orders; confirming it works.
- [ ] Database checks: `SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL;` is 0; the migrations `20261201130000` to `20261230100000` are listed; the e-mail allowance and default roles exist for a store shop (`roles` named Store Manager, Store Editor, Order Handler).
- [ ] Roles and plans screens: tick "Refund online payments" alone, the error and "Add required permissions" show.
- [ ] Switches stay off until a shop turns them on: order messages (D-111), email automations (D-132), campaign emails need the plan feature and the allowance (D-120).

## 7. Roll back
- Code: GitHub -> Actions -> *Deploy* -> run with the previous good `sha`; or the server-side compose command in OPERATIONS section 3. Migrations are not undone: they are additive.
- Switch the store off: set `STOREFRONT_ENABLED` / `WORKER_ENABLED` to `false`, `REDIS_ENABLED=false`, remove the containers (command in OPERATIONS 8.6), remove the GitHub variable.
- Data: `sudo posbuzz-ctl snapshot prod` before any manual fix; predeploy dumps are in `/opt/posbuzz/predeploy/`; restore steps in OPERATIONS section 3.
- Without the worker nothing runs on a schedule (payment rechecks, stock-hold expiry, domain polling, automations): do not offer online payments without it.

## 8. Watch in the first week
Healthchecks alerts (`server-health`, `db-backup`); `posbuzz-ctl logs prod backend` for 5xx; the worker log for failed jobs and the queue `system.dead-letter`; Resend bounces and complaints; MiMSMS balance;
payments stuck Pending in Online Store -> Payments; the monthly email allowance bars; disk and memory (`free -m`); first shops' orders end to end.
