#!/usr/bin/env bash
# Runs on the VPS as the deploy user: pull the images for one commit, restart
# one environment's stack, wait for health, and roll back to that environment's
# last good tag on failure.
#   deploy.sh staging|production <git sha>
set -euo pipefail

ENVIRONMENT="${1:?usage: deploy.sh staging|production <sha>}"
TAG="${2:?usage: deploy.sh staging|production <sha>}"

case "$ENVIRONMENT" in
  production) ROOT=/opt/posbuzz;         PROJECT=posclient;     CN=posbuzz;     SUFFIX=prod ;;
  staging)    ROOT=/opt/posbuzz-staging; PROJECT=posclient-stg; CN=posbuzz-stg; SUFFIX=stg  ;;
  *) echo "unknown environment: $ENVIRONMENT" >&2; exit 2 ;;
esac

cd "$ROOT"

# Staging-only settings (D-140) must never reach production. The backend refuses to start with them anyway; this stops the
# deploy before anything is pulled or restarted. Matches STAGING_MODE=true, a FIXED_OTP_CODE with a value, and the capture providers.
if [[ "$ENVIRONMENT" == production ]] && grep -qE '^(STAGING_MODE="?true|FIXED_OTP_CODE="?[0-9]|(SMS|EMAIL)_PROVIDER="?capture)' ./env/backend.env 2>/dev/null; then
  echo "refusing to deploy production: env/backend.env has a staging-only setting (STAGING_MODE, FIXED_OTP_CODE or a capture provider)" >&2
  exit 3
fi

COMPOSE=(docker compose -p "$PROJECT" --env-file ./env/stack.env -f docker-compose.prod.yml)
SERVICES=(backend admin consumer portfolio)
LAST_GOOD_FILE=./last-good-tag

export IMAGE_PREFIX="ghcr.io/posbuzz/posclient"

echo "$GHCR_TOKEN" | docker login ghcr.io -u posbuzz-deploy --password-stdin >/dev/null
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

# Online Store services (Step 11). Off unless this stack's env/stack.env switches them on; they are rolled out only after
# the apps above are healthy, and a failure there never rolls those back.
setting() { sed -n "s/^$1=//p" ./env/stack.env 2>/dev/null | tail -n 1 | tr -d "\"' \r"; }
STORE_PROFILES=()
STORE_SERVICES=()
if [[ "$(setting WORKER_ENABLED)" == true ]]; then
  STORE_PROFILES+=(--profile store-worker)
  STORE_SERVICES+=(redis worker)
fi
if [[ "$(setting STOREFRONT_ENABLED)" == true ]]; then
  STORE_PROFILES+=(--profile storefront)
  STORE_SERVICES+=(storefront)
fi
LAST_GOOD_STORE_FILE=./last-good-store-tag

wait_healthy() {
  local deadline=$((SECONDS + 240)) svc state
  for svc in "$@"; do
    while :; do
      state="$(docker inspect -f '{{.State.Health.Status}}' "$CN-$svc" 2>/dev/null || echo missing)"
      [[ "$state" == healthy ]] && break
      if (( SECONDS > deadline )); then echo "::unhealthy:: $svc is $state" >&2; return 1; fi
      sleep 3
    done
  done
}

PREVIOUS="$(cat "$LAST_GOOD_FILE" 2>/dev/null || true)"
echo "deploying $ENVIRONMENT $TAG (previous good: ${PREVIOUS:-none})"

# Safety net for migrations: images roll back, schema changes do not. Keep a
# fresh dump from just before every deploy (last 5), so a bad migration can be
# undone by restoring it. Skipped quietly if the database is not running yet.
mkdir -p predeploy
if docker exec "$CN-postgres" pg_isready -U postgres -q 2>/dev/null; then
  docker exec "$CN-postgres" pg_dump -U postgres -Fc -d posbuzz > "predeploy/$(date -u +%Y%m%dT%H%M%SZ)-before-${TAG:0:12}.dump" \
    || echo "warning: pre-deploy dump failed" >&2
  ls -1t predeploy | tail -n +6 | while read -r f; do rm -f "predeploy/$f"; done
fi

# backend/portfolio images are shared by both environments (tag = sha); the
# frontends bake in the API URL, so each environment has its own (sha-stg / sha-prod).
export TAG FRONT_TAG="${TAG}-${SUFFIX}"
"${COMPOSE[@]}" pull "${SERVICES[@]}"
"${COMPOSE[@]}" up -d --remove-orphans

# Rolls out the enabled Online Store services. Only those containers are touched (--no-deps). On failure they go back to
# the last tag they were healthy with, or are removed when there is none, and the function returns 1.
deploy_store() {
  local previous compose svc
  previous="$(cat "$LAST_GOOD_STORE_FILE" 2>/dev/null || true)"
  compose=("${COMPOSE[@]}" "${STORE_PROFILES[@]}")
  echo "deploying online store services: ${STORE_SERVICES[*]} (previous good: ${previous:-none})"
  if [[ " ${STORE_SERVICES[*]} " == *" storefront "* && -z "$(setting STORE_INTERNAL_SECRET)" ]]; then
    echo "store: STORE_INTERNAL_SECRET is not set in env/stack.env, the storefront would refuse to start" >&2
    return 1
  fi
  if STORE_TAG="$TAG" "${compose[@]}" pull "${STORE_SERVICES[@]}" \
    && STORE_TAG="$TAG" "${compose[@]}" up -d --no-deps "${STORE_SERVICES[@]}" \
    && wait_healthy "${STORE_SERVICES[@]}"; then
    echo "$TAG" > "$LAST_GOOD_STORE_FILE"
    return 0
  fi
  for svc in "${STORE_SERVICES[@]}"; do
    echo "--- $svc logs" >&2
    "${compose[@]}" logs --tail=40 "$svc" >&2 || true
  done
  if [[ -n "$previous" && "$previous" != "$TAG" ]]; then
    echo "rolling back online store services to $previous" >&2
    STORE_TAG="$previous" WORKER_TAG="$previous" "${compose[@]}" up -d --no-deps "${STORE_SERVICES[@]}" \
      && wait_healthy "${STORE_SERVICES[@]}" && echo "store rolled back to $previous" >&2 \
      || echo "STORE ROLLBACK ALSO UNHEALTHY" >&2
  else
    echo "no earlier online store version: removing the new containers" >&2
    for svc in "${STORE_SERVICES[@]}"; do
      [[ "$svc" == redis ]] || "${compose[@]}" rm -sf "$svc" >&2 || true
    done
  fi
  return 1
}

if wait_healthy postgres "${SERVICES[@]}"; then
  echo "$TAG" > "$LAST_GOOD_FILE"
  STORE_FAILED=
  if (( ${#STORE_SERVICES[@]} )); then
    deploy_store || STORE_FAILED=1
  fi
  STORE_KEEP="$(cat "$LAST_GOOD_STORE_FILE" 2>/dev/null || true)"
  # Keep only this deploy and the previous one (the rollback target) on disk;
  # images still used by the other environment are skipped by docker rmi.
  docker images --format '{{.Repository}}:{{.Tag}}' | grep '^ghcr.io/posbuzz/posclient-' \
    | grep -v -e ":${TAG}\(-stg\|-prod\)\?$" -e ":${PREVIOUS:-none}\(-stg\|-prod\)\?$" -e ":${STORE_KEEP:-none}$" \
    | xargs -r docker rmi >/dev/null 2>&1 || true
  docker image prune -f >/dev/null
  "${COMPOSE[@]}" ps
  echo "deploy ok: $ENVIRONMENT $TAG"
  # The apps are deployed either way; the workflow reads this line and fails a separate store check
  [[ -z "$STORE_FAILED" ]] || echo "STORE_DEPLOY=failed"
  exit 0
fi

echo "deploy FAILED, logs:" >&2
"${COMPOSE[@]}" logs --tail=40 backend >&2 || true
if [[ -n "$PREVIOUS" && "$PREVIOUS" != "$TAG" ]]; then
  echo "rolling back to $PREVIOUS" >&2
  export TAG="$PREVIOUS" FRONT_TAG="${PREVIOUS}-${SUFFIX}"
  # Frontends of tags deployed before staging existed have no suffix.
  docker image inspect "${IMAGE_PREFIX}-admin:${FRONT_TAG}" >/dev/null 2>&1 || export FRONT_TAG="$PREVIOUS"
  "${COMPOSE[@]}" up -d --remove-orphans
  wait_healthy postgres "${SERVICES[@]}" && echo "rolled back to $PREVIOUS" >&2 || echo "ROLLBACK ALSO UNHEALTHY" >&2
fi
exit 1
