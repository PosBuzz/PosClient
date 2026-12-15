# D-141 domain cutover runbook

Staging was executed and verified on 2026-12-15; its snapshot is `/root/staging-domain-20261215T074826Z`. Production is prepared for its normal main CI/CD deployment and has not been restarted. The commands below are an operational reference, not instructions to repeat the staging migration. The owner chose to leave the 23 legacy dual-flagged sales unchanged and hold production release for review. Do not merge into main or dispatch a production deployment until that review is resolved. Keep DuckDNS DNS/certificates and its temporary redirects until the local training videos are complete.
The domain-move branch is local only; deploy code through the normal pipeline before relying on its new default. Never manually replace production app images.

## Observed staging inventory, 2026-12-15 Asia/Dhaka
Read-only transaction against posbuzz-stg-postgres, all public text/varchar/json/jsonb columns scanned for both old bases:
- store_domains.hostname: exactly one SUBDOMAIN, consumer1.posbuzz.duckdns.org. No custom domain rows.
- short_links.target_url: no matching URLs.
- storefront_versions.data (JSONB): no matching URLs. Embedded navigation/footer/button URLs live here; no separate canonical/SEO hostname column exists in stores.
- invoice_links stores only a token, sale/shop IDs and dates, no absolute URL. INVOICE_BASE_URL and SHORT_LINK_BASE_URL should stay the API origin; PUBLIC_API_URL does not change.
- Other matches: branches.email (3), consumers.email (2), users.email (2), portfolio_settings.url/og_image/contact_email/sales_email (1 each), captured_messages.from_address (2). These are POS/contact/portfolio/history values, not free storefront addresses. Do not rewrite them.
Production must be inventoried independently at cutover; do not assume staging counts apply.

## 1. Preflight, snapshot and inventory (root shell on VPS)
Copy `deploy/ops/store-domain-cutover.sql` to `/root/domain-cutover.sql` with mode 600. The SQL matches only registered free addresses, refuses collisions and defaults to a rollback rehearsal.

```sh
sudo -i
# staging values; repeat later with production values below
STACK=/opt/posbuzz-staging
PROJECT=posclient-stg
DB=posbuzz-stg-postgres
API=posbuzz-stg-backend
WORKER=posbuzz-stg-worker
FRONT=posbuzz-stg-storefront
ENVIRONMENT=stg
OLD_BASE=posbuzz.duckdns.org
NEW_BASE=storefront.posbuzz.cloud
posbuzz-ctl snapshot "$ENVIRONMENT"
cp -p "$STACK/env/backend.env" "/root/backend-before-domain-$ENVIRONMENT.env"
cp -a /etc/nginx/sites-enabled/posbuzz-store "/root/nginx-store-before-cutover-$ENVIRONMENT"
docker exec "$DB" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "/root/domain-before-$ENVIRONMENT.dump"
chmod 600 "/root/domain-before-$ENVIRONMENT.dump"
nginx -t
certbot certificates
# Check STORE_BASE_DOMAIN and PUBLIC_API_URL only; never print the whole env file.
grep -E '^(STORE_BASE_DOMAIN|PUBLIC_API_URL|INVOICE_BASE_URL|SHORT_LINK_BASE_URL)=' "$STACK/env/backend.env"
# Inventory all public text/json columns again, reporting counts only. Use the read-only query below.
```

Run this inventory through `docker exec -i "$DB" sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`:
```sql
BEGIN READ ONLY;
SELECT hostname,kind,consumer_id FROM store_domains ORDER BY consumer_id,hostname;
DO $$DECLARE r record;n bigint;BEGIN
 FOR r IN SELECT table_name,column_name FROM information_schema.columns
 WHERE table_schema='public' AND data_type IN ('text','character varying','json','jsonb') LOOP
 EXECUTE format('SELECT count(*) FROM %I WHERE %I::text LIKE %L OR %I::text LIKE %L',r.table_name,r.column_name,'%posbuzz.duckdns.org%',r.column_name,'%posbuzz.com%') INTO n;
 IF n>0 THEN RAISE NOTICE '%.%: % rows',r.table_name,r.column_name,n;END IF;
 END LOOP;
END $$;
ROLLBACK;
```
If another table contains storefront URLs, inspect its meaning and extend the reviewed migration before proceeding. Do not replace a domain globally in all database strings. Confirm no active payment checkout is in progress; historical gateway callback/redirect records and sent messages are immutable history.

## 2. Rehearse, pause writes, migrate and recreate
```sh
# Rehearsal: default ROLLBACK, prints mapped hosts and counts.
docker exec -i "$DB" sh -c 'psql -X -v ON_ERROR_STOP=1 -v apply=false -v old_base="$1" -v new_base="$2" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' sh "$OLD_BASE" "$NEW_BASE" < /root/domain-cutover.sql
# Stop only this stack's API, worker and storefront during the brief maintenance window.
docker stop "$WORKER" "$API" "$FRONT"
# Apply only after reviewing the rehearsal output (all remaining counts must be zero).
docker exec -i "$DB" sh -c 'psql -X -v ON_ERROR_STOP=1 -v apply=true -v old_base="$1" -v new_base="$2" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' sh "$OLD_BASE" "$NEW_BASE" < /root/domain-cutover.sql
# Edit exactly STORE_BASE_DOMAIN to NEW_BASE. Keep PUBLIC_API_URL, INVOICE_BASE_URL and SHORT_LINK_BASE_URL unchanged.
sudoedit "$STACK/env/backend.env"
grep -E '^(STORE_BASE_DOMAIN|PUBLIC_API_URL|INVOICE_BASE_URL|SHORT_LINK_BASE_URL)=' "$STACK/env/backend.env"
cd "$STACK"
# Use the same deployed image tags: do not build/pull or change the version during a data cutover.
TAG=$(cat last-good-tag)
STORE_TAG=$(docker inspect "$FRONT" --format '{{.Config.Image}}' | sed 's/.*://')
WORKER_TAG=$(docker inspect "$WORKER" --format '{{.Config.Image}}' | sed 's/.*://')
# Read FRONT_TAG from the currently stopped consumer rather than guessing its staging suffix.
FRONT_TAG=$(docker inspect "$( [ "$ENVIRONMENT" = stg ] && echo posbuzz-stg-consumer || echo posbuzz-consumer )" --format '{{.Config.Image}}' | sed 's/.*://')
export IMAGE_PREFIX=ghcr.io/posbuzz/posclient TAG FRONT_TAG STORE_TAG WORKER_TAG
# Confirm compose uses the exact images already deployed before applying it.
docker compose -p "$PROJECT" --env-file env/stack.env -f docker-compose.prod.yml --profile storefront --profile store-worker config --images
# backend/worker read the changed env; storefront recreation flushes all host caches (including negative caches).
docker compose -p "$PROJECT" --env-file env/stack.env -f docker-compose.prod.yml --profile storefront --profile store-worker up -d --no-deps --pull never --force-recreate backend worker storefront
posbuzz-ctl status
```
Read the current compose image variables before executing: if the rendered backend/worker/storefront images differ from the stopped containers, stop and use the current image tags explicitly. Never change staging capture providers or FIXED_OTP_CODE while changing domains. Health-check API, publish a test change, and check both desktop and phone before retiring old names.

## 3. Verify then retire old staging routing after the videos
```sh
curl -f https://api.posbuzz.cloud/api/v1/health
curl -f https://consumer1.storefront.posbuzz.cloud/ -o /dev/null
curl -sI https://x.storefront.posbuzz.cloud/ # unknown store 404; noindex
curl -sI https://consumer1.storefront.posbuzz.cloud/api/revalidate # 404 externally
curl -f https://consumer1.posbuzz.cloud/login -o /dev/null
curl -f https://admin.posbuzz.cloud/login -o /dev/null
```
Check canonical/OG URLs and navigation point to the new store origin; check invoice and short-link redirects keep their API origin and tokens; place and cancel a sandbox order; inspect captured messages (no real sends). Confirm DB hostname mapping and SQL remaining counts. Removing old names breaks previously distributed storefront links; the owner should announce it or retain a deliberate redirect policy before retirement.

Only after the local training videos are complete, remove the temporary redirects and the section from `# ---- REMOVE AT CUTOVER (staging, old)` up to `# ---- NEW (D-141) production` in `/etc/nginx/sites-enabled/posbuzz-store` using `sudoedit`, keeping both new blocks and old production blocks. Then:
```sh
nginx -t && systemctl reload nginx
# Confirm no active nginx reference before deleting these two lineages.
nginx -T 2>&1 | grep 'posbuzz-duckdns' # should be empty
certbot delete --non-interactive --cert-name posbuzz-duckdns-apex
certbot delete --non-interactive --cert-name posbuzz-duckdns-wildcard
rm /opt/posbuzz-staging/env/duckdns.env
rm /usr/local/sbin/posbuzz-duckdns-cert
systemctl is-active certbot.timer # KEEP this shared timer
```
There is no dedicated DuckDNS timer in the observed setup: the shared certbot timer renewed its lineages. Check for any extra crontab/unit before deleting tokens. Revoke only the obsolete DuckDNS token on its account page after confirming no other service uses it. Do not change DuckDNS DNS earlier in the migration.

## 4. Production, separately after staging passes
Use the same rehearsal and reviewed SQL with:
```sh
STACK=/opt/posbuzz
PROJECT=posclient
DB=posbuzz-postgres
API=posbuzz-backend
WORKER=posbuzz-worker
FRONT=posbuzz-storefront
ENVIRONMENT=prod
OLD_BASE=posbuzz.com
NEW_BASE=storefront.posbuzz.xyz
```
First confirm a production storefront/worker has actually been deployed by the pipeline; preparation observed none listening on 3003. Do not run `docker stop` on nonexistent services or enable production as part of this preparation. Repeat snapshot, read-only inventory, collision review, maintenance migration, env change and same-version recreation. Validate actual registered shops from inventory, the app/admin/API/portfolio and posbuzz.com apex/www.
Retire only the section from `# ---- REMOVE AT CUTOVER (production, old)` up to `# ---- REMOVE AT CUTOVER (staging, old)` (or the next retained section if staging was already removed). `nginx -t` then graceful reload. **Keep posbuzz.conf's www/apex posbuzz.com blocks and their certificates**. Keep old Cloudflare wildcard DNS and Origin CA files until separately reviewed: they may still support another host. No wholesale zone deletion.

## 5. Separate production email switch
Resend posbuzz.xyz was verified during preparation (DKIM, rsend and send all verified); recheck immediately before switching. Create a sending-only API key allowed for posbuzz.xyz. Preserve the existing key safely for rollback; do not use a full-access management key in backend.env.
Snapshot/backup backend.env, then change only EMAIL_FROM to `PosBuzz <store@posbuzz.xyz>` and, if domain-scoped, RESEND_API_KEY to the new sending-only key. Recreate backend/worker with exactly the deployed image tags using the compose procedure above. Keep the existing Resend webhook secret unless its configuration actually changed. Test one email to the owner's approved address and inspect delivery/DKIM/SPF/DMARC; do not send campaigns as a test. Staging stays on capture. Keep posbuzz.com sender/domain/DNS until delivery and rollback are verified.

## Rollback
Before writes resume, restore the snapshot/dump plus backend.env backup and recreate same-version containers; restore the saved nginx store config then test/reload. If writes have resumed, do NOT restore the whole database and lose new sales: pause again and perform a reviewed inverse mapping of only moved hosts/URLs using the saved mapping and snapshot. JSON rewrites can include manual edits after cutover, so review them rather than blindly reverse everything. Keep old certificates/DNS until the rollback window ends.
