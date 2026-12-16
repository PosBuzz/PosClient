# Deploy and server setup (staging and production)

Two environments on one VPS (195.35.45.101, ssh port 22222), separate stacks, databases and secrets:

| | staging | production |
|---|---|---|
| domains | `posbuzz.cloud`, `api.` / `admin.` / `portfolio.` | `posbuzz.xyz`, `api.` / `admin.` / `portfolio.` |
| ports (127.0.0.1) | 4000 consumer, 4001 admin, 4002 portfolio, 4800 api | 3000, 3001, 3002, 8000 |
| directory | `/opt/posbuzz-staging` | `/opt/posbuzz` |
| containers / project | `posbuzz-stg-*` / `posclient-stg` | `posbuzz-*` / `posclient` |
| database volume | `posclient_stg_postgres_data` | `posclient_postgres_data` |

Branch flow (only `main` and `staging` exist long-term):
1. Work on a feature branch, open a PR **into `staging`**. CI runs on the PR.
2. Merge it: `staging` -> CI -> (green `All checks`) -> **Deploy** workflow builds the images and rolls out **staging** (`api.posbuzz.cloud` frontends, tag `<sha>-stg`).
3. Test on staging. Pull fresh production data into it any time: Actions -> **Refresh staging data**. It replaces the staging database with a fresh copy of production (nothing is merged) after saving staging's own data to `/opt/posbuzz-staging/snapshots/` (last 3 kept; the refresh aborts if the snapshot fails). To get old staging data back, stop staging backend/portfolio and run the `pg_restore` command printed at the end of the refresh log.
4. Open a PR **`staging` -> `main`** and merge it: `main` -> CI -> **Deploy** rolls out **production** (`api.posbuzz.xyz` frontends, tag `<sha>-prod`). Production only ever receives code that was merged on staging first (convention, not enforced by branch protection, see D-065).

The Deploy workflow picks the environment from the branch: `staging` -> staging, `main` -> production. It refuses a commit without a green `All checks`, or one that is not on that branch, builds only the apps whose files changed since the last successful deploy of that branch (the others are re-tagged in the registry, seconds, no rebuild; `admin`/`consumer` also count `contracts/`) - backend/portfolio (tag = sha) and the two frontends (tag `<sha>-stg` / `<sha>-prod`, API URL baked in), deploys over SSH, health-checks, rolls back on failure, smoke-tests the live site (status codes, cache headers, and that each frontend talks to its own API) and prunes old images.
Both deploys keep a pre-deploy `pg_dump` (last 5 in `predeploy/`) and roll back images, not migrations.
Re-deploy by hand: Actions -> Deploy -> Run workflow (pick the environment, optional `sha`). Hotfix: PR straight into `main`, then merge `main` back into `staging`.

## Server layout (shown for production; staging is the same under `/opt/posbuzz-staging`)
- `docker-compose.prod.yml`, `deploy.sh`: copied from the repo on every deploy.
- `env/stack.env` (DB password), `env/backend.env`, `env/portfolio.env`: server-only secrets, never in git. The Postgres password was rotated on 2026-10-15 (the old one had been committed). To rotate again: `ALTER USER postgres PASSWORD '…'` in the running container, update `DB_PASSWORD` in `stack.env` and `backend.env`, then `docker compose --env-file env/stack.env -f docker-compose.prod.yml up -d postgres backend` with `TAG=$(cat last-good-tag)`.
- `data/`: backend uploads, receipts, temp. `last-good-tag`: rollback target.
- Postgres uses the pre-existing volume `posclient_postgres_data`.
- Host nginx (`deploy/nginx/posbuzz.conf` -> `/etc/nginx/sites-enabled/posbuzz`) routes by hostname to the ports in the table above; staging also sends `X-Robots-Tag: noindex`.
- Certificates: `*.posbuzz.cloud` and `*.posbuzz.xyz` via certbot dns-cloudflare (`/root/.cloudflare*.ini`), auto-renewed.

## Online Store services (off until switched on)
Owner's steps in order: `docs/OPERATIONS.md` section 8. None of it has run on the server.

- **Compose:** `redis`, `worker` (profile `store-worker`) and `storefront` (profile `storefront`) in `docker-compose.prod.yml`.
  Redis has no published port and keeps an append-only file in the volume `<project>_redis_data`. The worker is the backend image
  running `node dist/src/worker`; its health check is the heartbeat file. The storefront listens on 127.0.0.1:3003 (staging 4003).
- **Switches:** `WORKER_ENABLED` and `STOREFRONT_ENABLED` in `env/stack.env`; `STOREFRONT_ENVIRONMENTS` (a GitHub Actions
  variable) makes the workflow build the storefront image. Both are needed for the storefront.
- **deploy.sh:** deploys and health-checks the existing apps first, exactly as before. Only then it updates the enabled store
  services with `--no-deps`. On failure it returns them to `last-good-store-tag` (or removes the new storefront/worker when
  there is none), leaves the apps alone, prints `STORE_DEPLOY=failed` and still exits 0; the workflow's **Check storefront**
  job turns that red. A storefront that does not build does not stop the other apps either.
- **Staging refresh:** stops the staging worker, empties its queues and starts it again, unless staging has a live SMS or email
  provider.
- **nginx (D-141, D-145):** `nginx/posbuzz-store.conf` plus the snippets `nginx/posbuzz-known-lookup.conf` and `nginx/posbuzz-known-proxy.conf` (custom-domain catch-all), installed by hand (OPERATIONS 8.4, 8.5). Production free addresses are
  `*.storefront.posbuzz.xyz`, staging `*.storefront.posbuzz.cloud`, both Cloudflare **DNS only** with our own Let's Encrypt certificates.
  Old proxied `*.posbuzz.com` and DuckDNS blocks remain, marked REMOVE AT CUTOVER. POS hosts and the public posbuzz.com site retain their routing.
- **Certificates:** `ops/cloudflare-wildcard-cert.sh`, installed as `/usr/local/sbin/posbuzz-cloudflare-cert`. Scoped Zone:DNS:Edit + Zone:Read token,
  restricted to posbuzz.xyz and posbuzz.cloud, stored only as root:root 600 `/etc/posbuzz/cloudflare.ini` (directory 700).
  Lineages `posbuzz-storefront-cloud` and `posbuzz-storefront-xyz` cover each apex plus wildcard. The existing certbot timer renews them;
  deploy hook `nginx -t && systemctl reload nginx`. Keep `ops/duckdns-cert.sh`, old lineages and token until the separate cutover.
- **Env templates:** `env-templates/`.

## Access and recovery
**Day-to-day operating guide: `docs/OPERATIONS.md`; on the server the helper `sudo posbuzz-ctl help` covers status, logs, restart, psql, snapshot, health, backup, drill.**

**Log in:** `ssh -i ~/.ssh/posbuzz_admin_ed25519 -p 22222 testadmin@195.35.45.101` (the owner's Mac has the alias `ssh posbuzz`). Password login and root login are disabled, so the **private key file is the only way in**. Then `sudo -i` (needs the `testadmin` password; docker needs sudo).
Handy: `sudo docker ps`, `sudo docker logs --tail 100 posbuzz-backend` (`posbuzz-stg-backend` for staging), `sudo systemctl list-timers`, `sudo /usr/local/sbin/posbuzz-health-check`, `sudo nginx -t && sudo systemctl reload nginx`.

**Who can do what:**
- GitHub secrets `DEPLOY_*` hold a key for the `deploy` user, forced to `/usr/local/bin/posbuzz-deploy-entry`, which only accepts `deploy staging|production <40-hex sha>` and `refresh-staging`.
- `testadmin` (key only) is the human admin. UFW allows 22222/80/443; fail2ban watches sshd.

**What to keep safe off the server** (in a password manager, never in git or a Google Doc):
1. The admin SSH private key `~/.ssh/posbuzz_admin_ed25519`.
2. The offline age private key (`age-private-key.txt`): the only key that can decrypt every R2 backup and the config backup.
3. The `testadmin` sudo password and the logins for GitHub, Cloudflare, Hostinger, R2, Healthchecks.io and UptimeRobot.
4. The encrypted server-config backup `posbuzz-server-config-<date>.tar.gz.age` (env files with all app secrets, drill key, Cloudflare token files, nginx, certificates, systemd units, SSH hardening). It is encrypted to the offline age key, so it can sit in cloud storage. Make a new one after any secret or config change: on the server, `tar czf - /opt/posbuzz/env /opt/posbuzz-staging/env /root/age-drill.key /root/.cloudflare*.ini /etc/nginx/sites-enabled/posbuzz /etc/letsencrypt /usr/local/bin/posbuzz-deploy-entry /usr/local/sbin/posbuzz-* /etc/systemd/system/{backup-db,health-check,restore-drill}.* | age -r <offline public key> > file.age`; restore with `age -d -i age-private-key.txt file.age | tar xz -C /`.

**If the admin key is lost:** Hostinger hPanel -> VPS -> Browser terminal (or add an SSH key / reset the root password there), log in as root, append a new public key to `/home/testadmin/.ssh/authorized_keys`. **If the whole VPS is lost:** a new Ubuntu VPS, restore the config backup, `docker volume create` the two Postgres volumes, restore the newest R2 backup into production (`age -d … | gunzip | psql`), add the `DEPLOY_*` secrets and the DNS records, then run Deploy for both branches.

## Env files in git
No `.env.docker` or `.env.docker.example` files are tracked (removed 2026-10-15) and the root `docker-compose.yml` is gone. Secrets live only on the server. The public frontend build values (API URL, root admin email) are `ENV` lines in `admin/Dockerfile` and `consumer/Dockerfile`. Old values remain in git history; the JWT/CSRF/revalidate secrets were regenerated and the DB password rotated, so only the history copy is stale.

## Database backups, alerts and restore drills
All run on the VPS as root from systemd timers; scripts live in `/usr/local/sbin/posbuzz-*` (source: `deploy/backup-db.sh`, `deploy/ops/`, units `deploy/backup-db.*`, `deploy/ops/*.service|timer`). Config and secrets are root-only in `/opt/posbuzz/env/` (`backup.env`: R2 keys, age public keys, backup ping URL; `health.env`: the two other ping URLs). Alerts go through Healthchecks.io (project "posbuzz": email now; add Telegram under Integrations and assign it to the three checks).

| timer | when | what | Healthchecks check |
|---|---|---|---|
| `backup-db.timer` | nightly 02:30 Dhaka | `pg_dump` -> gzip -> `age` (owner key + server drill key) -> R2 `posbuzz/daily/`, 14 days kept | `posbuzz-db-backup` (cron `30 2 * * *`, grace 2 h) |
| `health-check.timer` | every 5 min | disk < 80 %, memory < 85 %, all 10 containers healthy (plus the Online Store ones where switched on), docker/nginx/fail2ban running, certs > 14 days; pings only when all OK | `posbuzz-server-health` (period 5 min, grace 10 min) |
| `restore-drill.timer` | 1st of the month 04:00 Dhaka | restores the newest backup into a throwaway no-network Postgres and compares tables / sales / users with live | `posbuzz-restore-drill` (cron `0 4 1 * *`, grace 6 h) |

A missed ping (dead server, stuck job) alerts just like an explicit failure. Keys: the **owner's offline age key** is the recovery key (kept off the server); `/root/age-drill.key` lets the drill run unattended. Anyone who only reaches the R2 bucket still cannot read a backup. Manual restore: `rclone copyto R2:posbuzz/daily/<file> f.age; age -d -i key.txt f.age | gunzip | psql -U postgres -d <db>`. Run a drill on demand: `sudo /usr/local/sbin/posbuzz-restore-drill`. Backups made before 2026-10-15 17:46 UTC were encrypted to the owner key only.

## Edge security (Cloudflare + nginx)
- Cloudflare: SSL mode **Full (strict)** on both zones (the origin's HTTP->HTTPS redirect is never reached by Cloudflare, so it cannot loop), Always Use HTTPS on, one Free-plan rate-limit rule per zone named `login-bruteforce`: `(http.request.method eq "POST" and http.request.uri.path contains "/auth/login")`, 10 requests per 10 s per IP, block 10 s. It deliberately does **not** cover the refresh-token and logout routes: the app calls refresh in bursts on page load, and a rule that included them (2 per 10 s on `/api/v1/auth/*`) returned Cloudflare 429s, which browsers report as a misleading CORS error. A blocked request shows `server: cloudflare`, `error code: 1015`, `retry-after: 10`.
- nginx (`deploy/nginx/posbuzz.conf`, applied by hand to `/etc/nginx/sites-enabled/posbuzz`; test with `nginx -t`, keep the previous file): on the frontend hosts only, `Strict-Transport-Security: max-age=86400` (raise to 31536000 after a quiet week), an **enforced** low-risk CSP subset (`frame-ancestors`, `base-uri`, `object-src`, `form-action`) and a full CSP in **Report-Only** (violations show in the browser console, nothing is blocked). To enforce the full policy: click through staging with the console open, fix any violations, then rename the header to `Content-Security-Policy`. The API sets its own CSP/HSTS, so nginx skips `api.*`.

## Dependency security
CI audits production dependencies of backend, consumer, admin and portfolio (high+ fails the build; the only exception list is `.github/audit-exceptions.json`). As of 2026-10-15 `npm audit` (including dev dependencies) reports 0 findings in all four apps: backend moved to Jest 30 (drops the vulnerable `braces`/`micromatch`), and `package.json` overrides pin `typed-rest-client`'s `qs` (Stryker) and the `js-yaml` used by `@istanbuljs/load-nyc-config` (Jest coverage; avoids `sprintf-js`, which has no patched release). Re-check those overrides when Stryker/Jest are next upgraded. On 2026-10-24 an override also lifts `multer` (pinned by `@nestjs/platform-express`, even in 12.x) to ^2.5.0 for GHSA-q7qp-rjg7-q26m; drop it once NestJS ships a patched pin. The same day `body-parser` 2.4.0 and portfolio `next` 15.5.28 were picked up by `npm audit fix`. The backend image is built from `npm ci --omit=dev` (prisma is a real dependency since the container runs `prisma migrate deploy`). GitHub Dependabot alerts are on (notifications only); version-update and security-update PRs are off.

## Not covered yet
- Redis, the worker and the storefront are in the compose file but switched off everywhere; RabbitMQ is not deployed.
- The Online Store services have not been run on the server: the compose file was checked with a newer Docker Compose than the
  server may have, the deploy script against a stand-in `docker`, nginx in a container with test certificates.
- `posbuzz.com` has no DNS A record (left as is by the owner); the smoke test probes `portfolio.posbuzz.cloud` instead.
- Database rollback: the deploy rolls images back, not migrations.
