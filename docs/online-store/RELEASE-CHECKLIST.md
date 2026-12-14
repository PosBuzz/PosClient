# Online Store release checklist (owner)

Do it on **staging first, completely**, then production. Nothing in this list has been done on a server. Detail and commands:
[`docs/OPERATIONS.md`](../OPERATIONS.md) section 8, [`deploy/README.md`](../../deploy/README.md), decisions in [`docs/SYSTEM.md`](../SYSTEM.md) (D-110 to D-132).
Domains (decided 2026-12-14, D-139): production shops at **`<shop>.posbuzz.com`** (Cloudflare proxied, SSL Full; Universal SSL covers one level), staging shops at
**`<shop>.posbuzz.duckdns.org`** and the apex `posbuzz.duckdns.org` (DuckDNS, not Cloudflare; Let's Encrypt wildcard through DNS-01). `posbuzz.store` and `posbuzz.shop` are superseded.
The install order and commands are in OPERATIONS 8.4: nginx blocks and certificates on the server **before** the Cloudflare `*` record.

## 0. Decide and buy
- [x] Domains decided (D-139): `*.posbuzz.com` (production, existing Cloudflare zone) and `*.posbuzz.duckdns.org` (staging, DuckDNS, already pointing at the server). Nothing to buy.
- [ ] `free -m` on the server: each enabled stack adds up to about 1.7 GB (redis 384 MB, worker 768 MB, storefront 512 MB limits).
- [x] Decided (D-136, D-137): custom domains are **not** offered at launch (off for every plan; nothing to set up in 4.5 for launch), and there are **no email top-up packs** and no email price at launch.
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
| `STORE_BASE_DOMAIN` | production `posbuzz.com`; staging `posbuzz.duckdns.org` |
| `STORE_INTERNAL_SECRET` | `openssl rand -hex 32`, the same value in `env/stack.env` |
| `PAYMENT_ENCRYPTION_KEY` | `openssl rand -base64 32`. **Keep a copy in the password manager**: losing it means every shop retypes its gateway keys. Never copy production's to staging |
| `PUBLIC_API_URL` | `https://api.posbuzz.xyz` (staging `https://api.posbuzz.cloud`), no `/api/v1` |
| `STOREFRONT_INTERNAL_URL` | `http://storefront:3000` |
| `STORE_PLATFORM_DOMAINS` | `posbuzz.xyz,posbuzz.cloud,posbuzz.com,posbuzz.duckdns.org` (names no shop may connect; `posbuzz.com` and `posbuzz.duckdns.org` are also built in) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | from the Cloudinary console (see 1); the same three keys on both servers, values only on the server |
| `INVOICE_BASE_URL`, `SHORT_LINK_BASE_URL` | the API address if not set yet (D-087, D-094) |
| `REDIS_ENABLED`, `REDIS_HOST`, `REDIS_PORT`, `REDIS_PREFIX` | `true`, `redis`, `6379`, `posbuzz` once `WORKER_ENABLED=true`; keep `false` while there is no worker |
| `CF_HOSTNAMES_PROVIDER` | `none` (default). `cloudflare` only after 4.5, with `CF_API_TOKEN` (Custom Hostnames: Edit on the website zone only) and `CF_ZONE_ID`; optional `STORE_CNAME_TARGET` |
| `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM`, optional `EMAIL_REPLY_TO` | production only. `RESEND_API_KEY` is a **sending-only** key (created in Resend with the "Sending access" permission, for the domain `posbuzz.com`), never a full-access key. `EMAIL_FROM` = `PosBuzz <store@posbuzz.com>`: the Resend domain `posbuzz.com` is verified and sends through `send.posbuzz.com`, so its DKIM, return-path and the root SPF stay as they are; `_dmarc.posbuzz.com` is `p=none` (owner adds it). The Resend webhook points at `<PUBLIC_API_URL>/api/v1/webhooks/resend` |
| `SMS_PROVIDER=mimsms`, `MIMSMS_USERNAME`, `MIMSMS_API_KEY` | production only, after MiMSMS whitelists the server's outbound IP (D-085; enforcement not confirmed, the first real call worked from another IP). The sender name is **not** an env var: it is a sender ID assigned in the super-admin app, and must match one registered at MiMSMS exactly, spaces included |
| `EMAIL_CAMPAIGN_MAX_PER_HOUR` (2000), `EMAIL_CAMPAIGN_BATCH` (50), `SMS_PROVIDER_RATE_PER_SECOND`, `SMS_LOG_RETENTION_MONTHS` (13), `OUTBOX_RELAY_*`, `WORKER_SHUTDOWN_TIMEOUT_MS` | optional; defaults are fine |
| `TURNSTILE_SECRET_KEY` | **leave unset** (the storefront has no widget; a set key rejects every order) |
| `META_GRAPH_URL` | leave unset |
**Staging keeps `EMAIL_PROVIDER=none` and `SMS_PROVIDER` unset/`none`.** A data refresh copies real customers into staging.

`env/stack.env`: `STORE_INTERNAL_SECRET` (same value), `WORKER_ENABLED=true`, `STOREFRONT_ENABLED=true`, `PORT_STOREFRONT` (production 3003, **staging 4003**),
`STORE_API_URL=http://backend:8000`, `STOREFRONT_CLIENT_IP_HEADER=x-real-ip`, `STOREFRONT_NOINDEX=true` on staging, `STOREFRONT_ORDERS_ENABLED=true`.
After editing an env file recreate the container (`restart` does not read it; command in OPERATIONS section 3, "Change a setting").

## 3. Order of deployment
1. [ ] Section 1 done on staging. Merge the PR into `staging`; the deploy applies the migrations. Watch the Deploy run (rolls back images, not migrations).
2. [ ] Section 2 on staging, then 4 on staging, then GitHub variable `STOREFRONT_ENVIRONMENTS=staging` and re-run *Deploy* for staging (storefront, redis, worker start after the apps).
3. [ ] Test on staging (section 6). Fix forward.
4. [ ] Section 1 and 2 on production, **then** PR `staging` into `main`. Variable `STOREFRONT_ENVIRONMENTS=staging production`.

## 4. Cloudflare, DNS, nginx
1. [ ] **Staging first (no Cloudflare):** DuckDNS token in `/opt/posbuzz-staging/env/duckdns.env` (root only, `DUCKDNS_TOKEN=...`); `sudo posbuzz-duckdns-cert issue` (two Let's Encrypt certificates, renewed by the certbot timer, nginx reloaded by its deploy hook). OPERATIONS 8.4 B.
2. [ ] **Production origin certificate:** Cloudflare Origin CA for `*.posbuzz.com` and `posbuzz.com`, saved as `/etc/ssl/posbuzz-store/origin.pem` / `origin.key` (root only).
3. [ ] Copy `deploy/nginx/cloudflare-real-ip.conf` to `/etc/nginx/snippets/` and `deploy/nginx/posbuzz-store.conf` to `/etc/nginx/sites-enabled/posbuzz-store`. It has no default server (unknown names never get store content). `sudo nginx -t`, then reload. Compare the IP ranges with https://www.cloudflare.com/ips/. Run the staging curl checks of OPERATIONS 8.4.
4. [ ] **Only then** the Cloudflare record `A *` -> `195.35.45.101` **Proxied**, with SSL **Full**, Always Use HTTPS on, minimum TLS 1.2 (full list in OPERATIONS 8.4). Existing MX, DKIM, SPF, Resend CNAME and `send.` records stay untouched. Run the production curl checks.
5. [ ] Copy `deploy/ops/health-check.sh` to `/usr/local/sbin/posbuzz-health-check` and `deploy/ops/posbuzz-ctl.sh` to `/usr/local/sbin/posbuzz-ctl`.
6. [ ] Email domain: Resend domain verified, SPF/DKIM/DMARC records in Cloudflare (DNS only, not proxied).
7. [ ] Custom domains (optional): Cloudflare for SaaS on the website zone (fallback origin, `customers.` CNAME target, the limited token). **Try one real domain on staging first**: whether Full (strict) accepts the origin certificate for custom hostnames has never been tested.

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
