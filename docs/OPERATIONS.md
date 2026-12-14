# Operating the PosBuzz server

Day-to-day guide. Architecture and the why: [`SYSTEM.md`](SYSTEM.md). File-level detail of the deploy setup: [`deploy/README.md`](../deploy/README.md).
No secrets are written here: passwords and private keys live in the owner's password manager.

## 0. Rules of thumb
- **Deploys go through GitHub, not through the server.** Merge into `staging` to deploy staging; merge `staging` into `main` to deploy production.
- Production and staging share one VPS but are separate stacks and databases. Check the name before you type: `posbuzz-*` is production, `posbuzz-stg-*` is staging.
- Before any manual work on production data: `sudo posbuzz-ctl snapshot prod`.
- Everything on the server runs as root through `sudo`. Prefer the helper `posbuzz-ctl` (below); it only reads, restarts one container, or calls the existing scripts.

## 1. Get in
```
ssh posbuzz          # shortcut on the owner's Mac; the full form is
ssh -i ~/.ssh/posbuzz_admin_ed25519 -p 22222 testadmin@195.35.45.101
sudo -i              # when you need root (asks for the testadmin password)
```
Password login is disabled: the key file is the only way in. Lost key and recovery: `deploy/README.md` ("Access and recovery").

## 2. The helper: `sudo posbuzz-ctl`
| Command | What it does |
|---|---|
| `status` | containers (with deployed commit), timers, disk, memory, deployed commits per environment |
| `logs prod backend [200]` | follow a container's log (Ctrl+C to stop). Services: `backend admin consumer portfolio postgres` (and `storefront worker redis` where switched on, section 8); use `stg` for staging |
| `restart stg portfolio` | restart ONE container (keeps its image and env) |
| `psql prod` | SQL shell. Read first, write only after a snapshot |
| `shell prod backend` | `sh` inside a container |
| `health` | run the 5-minute health check now |
| `backup` / `drill` | run the R2 backup / the restore test now |
| `snapshot prod` | dump the database to `/root/manual-dumps/` and print the restore command |
| `last-deploys` | commit deployed to each environment (and counts of safety dumps) |

## 3. Everyday tasks
**See if everything is fine:** `sudo posbuzz-ctl status`. All containers should say `(healthy)`. The health check runs every 5 minutes by itself and alerts you.

**Deploy a change:** PR into `staging` → merge → wait for the Deploy run (Actions tab) → test on posbuzz.cloud → PR `staging` into `main` → merge → production deploys. Nothing to do on the server.

**Redeploy / roll back:** GitHub → Actions → *Deploy* → *Run workflow* → choose the environment and (optionally) a commit `sha` that is on that branch and passed CI. A bad deploy rolls back by itself when the health checks fail (images only, not database migrations).
Server-side emergency rollback (only works while the old images are still on the server, which keeps the current and previous deploy):
```
cd /opt/posbuzz        # or /opt/posbuzz-staging
export IMAGE_PREFIX=ghcr.io/posbuzz/posclient TAG=<old full sha> FRONT_TAG=<old full sha>-prod      # -stg for staging
sudo -E docker compose -p posclient --env-file env/stack.env -f docker-compose.prod.yml up -d        # -p posclient-stg for staging
```

**Look at logs:** `sudo posbuzz-ctl logs prod backend 200`. Slow database statements (over 500 ms) are in the Postgres log: `sudo docker logs posbuzz-postgres 2>&1 | grep duration | tail`.

**Restart something that is stuck:** `sudo posbuzz-ctl restart prod backend` (a restart does NOT pick up changed env files; see "Change a setting").

**Refresh staging with production data:** Actions → *Refresh staging data*. Staging's own data is saved first in `/opt/posbuzz-staging/snapshots/` (last 3). To bring a snapshot back: stop staging backend and portfolio, then `docker exec -i posbuzz-stg-postgres pg_restore -U postgres -d posbuzz --clean --if-exists --no-owner < <snapshot file>`, start them again.

**Change a setting / secret:** edit the env file, then recreate the container so it reads it (`restart` is not enough):
```
sudoedit /opt/posbuzz/env/backend.env          # production API settings (staging: /opt/posbuzz-staging/env/backend.env)
cd /opt/posbuzz && export IMAGE_PREFIX=ghcr.io/posbuzz/posclient TAG=$(cat last-good-tag) FRONT_TAG=$(cat last-good-tag)-prod
sudo -E docker compose -p posclient --env-file env/stack.env -f docker-compose.prod.yml up -d --force-recreate backend
```
Changing `JWT_SECRET_KEY` logs everyone out. After any secret change, make a fresh encrypted config backup (`deploy/README.md`, "What to keep safe").

**Database access and restore:**
- Production data = Docker volume `posclient_postgres_data`. Dumps taken before every deploy: `/opt/posbuzz/predeploy/` (last 5). Nightly encrypted backups: Cloudflare R2 bucket `posbuzz`, folder `daily/` (14 days).
- List R2 backups: `sudo bash -c 'source /opt/posbuzz/env/backup.env; export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY RCLONE_CONFIG_R2_ENDPOINT=https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true; rclone lsl R2:posbuzz/daily'`
- Restoring a backup: download it, `age -d -i <key> file.age | gunzip | psql …`. The server's drill key (`/root/age-drill.key`) opens backups made after 2026-10-15 17:46 UTC; older ones need the owner's offline key. Test it any time with `sudo posbuzz-ctl drill`.
- Never restore over production without a `snapshot` first, and stop the backend while you do.

**Certificates:** renew by themselves (`certbot` timer; the health check alerts when one has under 14 days left). Check: `sudo certbot certificates`. Dry run: `sudo certbot renew --dry-run`.

**Change nginx:** edit the repo file `deploy/nginx/posbuzz.conf` (via a PR), copy it to `/etc/nginx/sites-enabled/posbuzz` after `cp` of the old one to a backup, then `sudo nginx -t && sudo systemctl reload nginx`. Never reload without `nginx -t`.

**Updates and reboots:** security updates install by themselves. If `/var/run/reboot-required` exists, reboot in a quiet hour: `sudo reboot`; containers start again on their own (`restart: unless-stopped`); check `sudo posbuzz-ctl status` and wait for the next health-check ping.

**Rotate secrets** (a few times a year, or after any leak):
- *Postgres password:* `ALTER USER postgres PASSWORD '…'` in the running database, then update `DB_PASSWORD` in `env/stack.env` and `env/backend.env`, then `up -d postgres backend` (command above).
- *Cloudinary API secret:* create a new API key in the Cloudinary console (Settings → API Keys), put `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in `env/backend.env`, recreate the backend (command above), then delete the old key in the console. Uploads keep working throughout because the browser asks the backend for a fresh signature on every upload.
- *R2 keys / Healthchecks URLs:* edit `/opt/posbuzz/env/backup.env` or `health.env`; test with `sudo posbuzz-ctl backup`.
- *Cloudflare token (certificates):* edit `/root/.cloudflare.ini` and `/root/.cloudflare-xyz.ini`; test with `sudo certbot renew --dry-run`.
- *Deploy key:* generate a new key pair, replace the GitHub secret `DEPLOY_SSH_KEY` and the key in `/home/deploy/.ssh/authorized_keys` (keep the `restrict,command="/usr/local/bin/posbuzz-deploy-entry"` prefix).
- *Admin SSH key / a new person:* append their public key to `/home/testadmin/.ssh/authorized_keys`; remove a key by deleting its line.

## 4. When something is wrong
| Symptom | Usual cause | What to do |
|---|---|---|
| Alert: *server-health* | the message lists it: disk, memory, an unhealthy container, nginx/docker/fail2ban down, or a certificate | `sudo posbuzz-ctl status`, then `logs` for the container named in the alert |
| Alert: *db-backup* missed | backup script failed, R2 keys wrong, or server was down | `sudo posbuzz-ctl backup`; read the error; check `backup.env` |
| Alert: *restore-drill* | newest backup missing, too old, or cannot be restored | `sudo posbuzz-ctl drill`; the failure message says which |
| Site shows Cloudflare **522 / 521** | origin not answering | server down? `ssh posbuzz`; `sudo systemctl status nginx`; `sudo ufw status` (must allow 80/443) |
| **502 / 504** from nginx | a container is down or restarting | `sudo posbuzz-ctl status`, `logs prod backend`, `restart prod backend` |
| Deploy workflow red | image build, SSH, or health check failed | open the failed job in Actions; the log of the unhealthy container is printed at the end of the deploy step |
| Deploy red at "Resolve commit" | CI was not green or was cancelled for that commit | fix CI, or re-run CI; do not bypass |
| Browser shows a CORS error on `/auth/…` with status 429 | Cloudflare's rate-limit rule (`server: cloudflare`, `error code: 1015`), not the app: it answers without CORS headers | wait 10 s; the rule only covers `/auth/login*` (10 per 10 s per IP); check or loosen it in Cloudflare -> Security -> WAF -> Rate limiting rules |
| Page still shows an old version | should not happen: `index.html` and `sw.js` are never cached | hard refresh once, check `curl -I https://posbuzz.xyz/sw.js` shows `no-store` |
| A super-admin cannot sign in: asks for a code that never arrives | email not delivered (bounced address, `EMAIL_PROVIDER`/`RESEND_API_KEY` wrong) or the email address on the account is a placeholder | another super-admin: admin app → Security → reset their two-step login. The last super-admin: on the server, in `backend/`, `npm run superadmin:reset-2fa -- --email <address>` (needs `DATABASE_URL`; it marks the email unconfirmed so the password alone signs in once, then the person confirms the email again in Account & Security). It is audited |
| Disk filling | old images/dumps | `docker image prune -af --filter until=72h`; check `/opt/*/predeploy`, `/root/manual-dumps` |

## 5. Monitoring in one place
- **Healthchecks.io** (project *posbuzz*): `posbuzz-server-health` (every 5 min), `posbuzz-db-backup` (nightly 02:30 Dhaka), `posbuzz-restore-drill` (monthly). Missed pings alert like failures.
- **UptimeRobot** (owner's account): HTTP checks for the four production and four staging URLs.
- **GitHub**: email on failed workflows. **Cloudflare**: traffic and security events per zone.
- All alert channels are the owner's email and Telegram.

## 6. Don't
- Don't run `docker compose down -v`, `docker volume rm`, or `docker system prune --volumes` on the server: the Postgres volumes hold the data.
- Don't edit files in `/opt/*` that the pipeline installs (`docker-compose.prod.yml`, `deploy.sh`): the next deploy overwrites them. Change them in the repo.
- Don't paste secrets into chats, tickets or Google Docs. Don't commit `.env*` files.
- Don't point staging at production services or copy staging data into production.

## 7. Local development notes (not the server)
Nothing here touches the VPS: Redis and the background worker (D-082 in `SYSTEM.md`) are not switched on there yet; the owner's steps are in section 8.
- **Local worker:** `docker compose -f docker-compose.e2e.yml up -d --wait`, build the backend, then `REDIS_ENABLED=true REDIS_PORT=56380 WORKER_NOOP_PROCESSORS=true npm run start:worker` in `backend/` (more settings in `backend/.env.example`). Ctrl-C or SIGTERM drains it.
- **Containerised worker:** `docker compose -f docker-compose.e2e.yml --profile worker up -d --build --wait worker`; stop it with `docker compose -f docker-compose.e2e.yml stop worker` (the same graceful drain).
- **See the queues:** `docker compose -f docker-compose.e2e.yml exec redis redis-cli --scan --pattern 'posbuzz_e2e*:bull:*'`; failed work is copied to the queue `system.dead-letter`.
- Reset a local stack with `docker compose -f docker-compose.e2e.yml down` (Postgres and Redis keep nothing).

## 8. Online Store: first rollout and the owner's tasks (Step 11)
Nothing here has been done on the server. The code, compose services, nginx files and workflow jobs exist; every switch is off,
and with them off a deploy runs exactly the same docker commands as before. Do it on **staging first**, completely, then production.
File-level detail: [`deploy/README.md`](../deploy/README.md) ("Online Store services").

### 8.1 Before the Online Store code reaches an environment at all
Database migrations run by themselves when the new backend starts, so run these **before** that merge or deploy (D-089, D-078):
```
sudo posbuzz-ctl snapshot prod
sudo posbuzz-ctl psql prod
SELECT id, quantity, reserved_quantity FROM inventory_batches WHERE reserved_quantity < 0 OR reserved_quantity > quantity;
SELECT id, consumer_id, sale_number FROM sales WHERE is_online_order AND is_delivery_later;
```
Both must return no rows. A batch that breaks the first rule can no longer be updated at all after the migration (fix its
`reserved_quantity` first); a sale in the second list cannot be updated, even to cancel it, until one of its two flags is cleared.
Repeat for `stg`.

Also before that merge (D-080, D-121): the consumer app no longer carries the old unsigned Cloudinary upload settings, so **picture
uploads in the existing POS work only when `env/backend.env` has `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and
`CLOUDINARY_API_SECRET`**; without all three the upload endpoint answers 503 "Image uploads are not set up yet." Check them on both
servers first (`sudo posbuzz-ctl` shows how to read the env file), and add them if missing (section 3 explains the Cloudinary key).

### 8.2 Decide and buy (owner)
- The website domain for shops' free addresses (the owner's answer is `posbuzz.store`, PLAN 27.4 Q1, and the nginx file now says it; older PLAN sections write `posbuzz.shop` as a stand-in) and a **different** one, or a separate zone, for
  staging. `posbuzz.cloud` cannot be it: its subdomains already open the staging POS.
- Check the server has room: `free -m`. Each enabled stack may use up to about 1.7 GB more (redis 384 MB, worker 768 MB,
  storefront 512 MB are the limits).

### 8.3 Secrets and settings (on the server; never in git)
Templates with no values: `deploy/env-templates/store.backend.env.example` and `store.stack.env.example`.
1. Make new values for **each environment**: `openssl rand -hex 32` (STORE_INTERNAL_SECRET), `openssl rand -base64 32`
   (PAYMENT_ENCRYPTION_KEY). Put the encryption key in the password manager: losing it means every shop types its gateway keys again.
2. Add the backend lines to `env/backend.env`: `STORE_BASE_DOMAIN`, `STORE_INTERNAL_SECRET`, `PAYMENT_ENCRYPTION_KEY`,
   `PUBLIC_API_URL` (`https://api.posbuzz.xyz`, staging `https://api.posbuzz.cloud`), `CLOUDINARY_CLOUD_NAME`,
   `STORE_PLATFORM_DOMAINS`, `STOREFRONT_INTERNAL_URL=http://storefront:3000`, `CF_HOSTNAMES_PROVIDER` (see 8.5). Also set
   `INVOICE_BASE_URL` and `SHORT_LINK_BASE_URL` to the API address if they are not set yet (D-087, D-094).
3. Add the stack lines to `env/stack.env`: `STORE_INTERNAL_SECRET` (the same value), `WORKER_ENABLED`, `STOREFRONT_ENABLED`,
   and on staging `PORT_STOREFRONT=4003`, `STOREFRONT_NOINDEX=true`. Production uses port 3003.
4. When `WORKER_ENABLED=true`, also set `REDIS_ENABLED=true` and `REDIS_HOST=redis` in `env/backend.env` (the API then queues
   work for the worker). With the worker off, keep `REDIS_ENABLED=false`.
5. **Email and SMS (needed for order messages, campaigns, two-step login and invoices; with the defaults nothing is sent and
   the API still starts):** `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` (the signing secret of the Resend
   webhook that points at `<PUBLIC_API_URL>/api/v1/webhooks/resend`), `EMAIL_FROM` (a verified
   Resend sender such as `PosBuzz <no-reply@mail.<website domain>>`, with its SPF, DKIM and DMARC records added in Cloudflare) and
   optionally `EMAIL_REPLY_TO`; `SMS_PROVIDER=mimsms`, `MIMSMS_USERNAME`, `MIMSMS_API_KEY` after MiMSMS has whitelisted the server's
   outbound IP (D-085; whether MiMSMS enforces the whitelist is not confirmed: the first real call worked from a non-server IP, so check with MiMSMS before relying on either answer). The sender name MiMSMS needs (`SenderName`, for example `QUIZ BOX BD`, spaces allowed) is not an env var: it is a sender ID that super-admin creates and assigns to a shop, and it must match a sender registered at MiMSMS exactly. Numbers go out as `8801XXXXXXXXX` (MiMSMS refuses `01XXXXXXXXX` with statusCode 206); `SmsService` normalises them. If you ever put a value with spaces in an env file, quote it. Optional tuning, defaults are fine: `EMAIL_CAMPAIGN_MAX_PER_HOUR` (2000), `EMAIL_CAMPAIGN_BATCH` (50),
   `SMS_PROVIDER_RATE_PER_SECOND`, `SMS_LOG_RETENTION_MONTHS` (13), `SMS_DEFAULT_SENDER_ID` (mock provider only), `OUTBOX_RELAY_*`,
   `WORKER_SHUTDOWN_TIMEOUT_MS`. Leave `TURNSTILE_SECRET_KEY` unset: the storefront has no widget yet (D-095) and a set key would
   reject every order. `SMTP_*` is for a local mail catcher only. Staging keeps both providers off (next paragraph).
- **Staging safety:** a staging data refresh copies real customers into staging. Keep `SMS_PROVIDER` unset or `none` and
  `EMAIL_PROVIDER=none` there; the refresh script refuses to restart the staging worker if a live provider is set. Never copy
  production's `PAYMENT_ENCRYPTION_KEY` to staging.

### 8.4 DNS, certificate, nginx (production names shown)
1. Cloudflare, website zone: proxied `A` records for `@` and `*` to the server; SSL mode **Full (strict)**; an Origin CA
   certificate for the domain and its wildcard, saved as `/etc/ssl/posbuzz-store/origin.pem` and `origin.key` (root only).
   Staging: the same under `/etc/ssl/posbuzz-store-stg/`.
2. Install `deploy/nginx/cloudflare-real-ip.conf` to `/etc/nginx/snippets/` and `deploy/nginx/posbuzz-store.conf` to
   `/etc/nginx/sites-enabled/posbuzz-store`, after replacing `STAGING-STORE-DOMAIN` with the staging website domain (and `posbuzz.store` if a different production domain is bought).
   Read the note at the top first: it becomes the server's default site for unknown names. `sudo nginx -t`, then reload.
3. Compare the ranges in the snippet with https://www.cloudflare.com/ips/ .

### 8.5 Custom domains (only when wanted)
Cloudflare for SaaS on the website zone: a fallback origin record, a `customers.` CNAME target, a token limited to "Custom
Hostnames: Edit" on that zone; then `CF_HOSTNAMES_PROVIDER=cloudflare`, `CF_API_TOKEN`, `CF_ZONE_ID`. **Try one real domain on
staging first**: whether Full (strict) accepts the origin certificate for custom hostnames has never been tested (PLAN 4.3).
Until then leave `CF_HOSTNAMES_PROVIDER=none`.

### 8.6 Switch it on
1. The deploy script and compose file reach the server with the next deploy by themselves. The health check and `posbuzz-ctl`
   are installed by hand: copy `deploy/ops/health-check.sh` to `/usr/local/sbin/posbuzz-health-check` and
   `deploy/ops/posbuzz-ctl.sh` to `/usr/local/sbin/posbuzz-ctl`.
2. GitHub -> Settings -> Secrets and variables -> Actions -> **Variables**: `STOREFRONT_ENVIRONMENTS` = `staging` (later
   `staging production`). Optionally `STOREFRONT_SMOKE_URL_STAGING` / `_PRODUCTION`: a public shop address to probe.
3. Run *Deploy* for the environment. The apps deploy and are checked first; then redis, worker and storefront. If those fail,
   they are rolled back (or removed the first time), the apps stay deployed, and the job **Check storefront** is red.
4. Check: `sudo posbuzz-ctl status` (new containers healthy), the API's `/health` shows the queue with one worker, a shop's
   address opens, publishing a product shows up.

**Switch it off:** set the switch to `false` in `env/stack.env`, set `REDIS_ENABLED=false` if the worker goes, then remove the
containers: `cd /opt/posbuzz && IMAGE_PREFIX=ghcr.io/posbuzz/posclient TAG=$(cat last-good-tag) FRONT_TAG=$(cat last-good-tag)-prod sudo -E docker compose -p posclient --env-file env/stack.env -f docker-compose.prod.yml --profile storefront --profile store-worker rm -sf storefront worker redis`
(a deploy never removes them by itself). Remove the GitHub variable too.

**Without the worker** nothing runs on a schedule: no payment rechecks, stock holds do not expire, custom domains are not
polled and server-side Purchase events are not sent. Do not offer online payments without it.

### 8.7 Payment gateways (with the shop that owns the merchant account)
- **SSLCommerz refunds:** ask SSLCommerz to register the server's outbound IP (`curl -4 https://ifconfig.me` on the server)
  for the shop's store ID; refunds are refused from unregistered addresses. bKash may ask for the same IP at onboarding.
- **Notification (IPN) addresses:** set `PUBLIC_API_URL` first. The shop copies the address from POS -> Online Store ->
  Payments ("What to give your gateway") and sends it to the support of **aamarPay**, **bKash**, **ShurjoPay** and **PayStation** (PayStation sends it for successful payments only). SSLCommerz
  and PortWallet receive it with each payment; EPS has none we can read. "Make a new address" kills the old one.
  For bKash, Amazon SNS sends a confirmation first; the server answers it by itself.
- **A 10 taka pilot for every gateway before shops are told about it:** Live keys, "Test connection" in Live, switch On,
  one real order of 10 taka. PayStation (D-103) was built from its documentation and checked by hand against its real sandbox (never with a merchant account of a real shop): the shop signs up at
  https://merchant.paystation.com.bd/registration (Merchant ID and password; PayStation says whether the live API needs the server's IP or
  the shop's domain registered, ask at registration), tries Sandbox first with the sandbox merchant ID and password it publishes in its
  documentation, then Live. Check: the order turns Paid once, the money is in the gateway panel, the Payment dialog's history
  of checks shows the answers, close the browser on a second try and see the recheck record it, then refund (from PosBuzz for
  SSLCommerz, bKash and PortWallet; in the gateway panel for the others, PayStation included). Where there is an IPN, check it arrived
  (`payment_webhook_logs`). None of the gateways has been tried with a real merchant account.

### 8.8 Messages, plans and notices (owner and super-admin)
- **Order messages (D-111):** each shop switches "order placed" and "payment received" messages (SMS and/or email) on itself under
  Online Store -> Settings -> Order messages. They are off for every shop until then. SMS stops at zero credit (a shop with no SMS
  credit gets no text), email needs the email provider of 8.3 step 5. Nothing is sent from staging.
- **Email allowance (D-120):** the plan feature "Campaign emails per month" (Messaging group) is blank (no limit) on every plan after
  the migration except that Enterprise gets the row, also blank. Set a number per plan in Super admin -> Plans if campaign email
  should be limited; 0 means no campaign email. Sign-in codes, invoices and order messages are never counted. Email has no price yet.
- **Plans and roles:** Order Handler keeps the `sales` permission (D-120); the roles Store Manager, Store Editor and Order Handler are
  created for a shop when its Online Store is first set up (a plan with the feature, or Enterprise), not by a migration. Check one
  shop's Staff -> Roles screen after the first shop is set up; refunds, payment settings and order-message switches stay with the Admin
  unless the owner grants them.
- **bKash notifications (SNS):** the address from Online Store -> Payments goes to bKash support; bKash then sends an Amazon SNS
  confirmation that the server answers itself. **ShurjoPay** and **PayStation** also need the shop's notification address sent to
  their support (8.7). None of this works until `PUBLIC_API_URL` is correct.
