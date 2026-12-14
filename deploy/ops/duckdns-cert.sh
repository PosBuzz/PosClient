#!/usr/bin/env bash
# Let's Encrypt certificates for the STAGING storefront names (posbuzz.duckdns.org and *.posbuzz.duckdns.org), validated by
# DNS-01 through the DuckDNS update API. Runs on the VPS as root. Install by hand (docs/OPERATIONS.md 8.4):
#   sudo install -m 755 deploy/ops/duckdns-cert.sh /usr/local/sbin/posbuzz-duckdns-cert
#
#   posbuzz-duckdns-cert issue [--dry-run]   first issue of both certificates (apex and wildcard), reload nginx
#   posbuzz-duckdns-cert renew-test          certbot renew --dry-run (against Let's Encrypt's staging service)
#   posbuzz-duckdns-cert auth | cleanup      certbot's manual hooks (called by certbot, also on every renewal)
#
# The DuckDNS token is read from the environment variable DUCKDNS_TOKEN. Certbot's renewal timer does not have your shell's
# environment, so when the variable is unset the script reads it from /opt/posbuzz-staging/env/duckdns.env, a root-only file
# (chmod 600) holding one line:  DUCKDNS_TOKEN=<the token from the DuckDNS account page>
# The token is never printed, never put on a command line (so not in `ps`) and never written anywhere by this script.
#
# Two certificates, not one: DuckDNS keeps a single TXT record per name, and the apex and the wildcard are both validated at
# _acme-challenge.posbuzz.duckdns.org, so a certificate for both names cannot be validated. The lineages are
# posbuzz-duckdns-apex and posbuzz-duckdns-wildcard (paths used by deploy/nginx/posbuzz-store.conf).
set -euo pipefail

SUB="${DUCKDNS_SUBDOMAIN:-posbuzz}"          # the DuckDNS name: <SUB>.duckdns.org
ENV_FILE="${DUCKDNS_ENV_FILE:-/opt/posbuzz-staging/env/duckdns.env}"
API="${DUCKDNS_API:-https://www.duckdns.org/update}"
# How long to wait after setting the TXT record. DuckDNS serves TXT with a 60 second TTL, and the apex and wildcard
# certificates are issued back to back on the same name (_acme-challenge.posbuzz.duckdns.org): with less than the TTL
# the resolver still returns the previous token and Let's Encrypt fails with "Incorrect TXT record ... found". 40 failed
# for the second certificate in a real run; 90 worked.
WAIT="${DUCKDNS_PROPAGATION_SECONDS:-90}"
SELF="$(readlink -f "${BASH_SOURCE[0]}")"

load_token() {
  if [ -z "${DUCKDNS_TOKEN:-}" ] && [ -r "$ENV_FILE" ]; then
    DUCKDNS_TOKEN="$(sed -n 's/^DUCKDNS_TOKEN=//p' "$ENV_FILE" | head -1 | tr -d "\"'\r")"
  fi
  [ -n "${DUCKDNS_TOKEN:-}" ] || { echo "DUCKDNS_TOKEN is not set (environment or $ENV_FILE)" >&2; exit 1; }
}

# One call to the DuckDNS update API. The URL (it carries the token) goes to curl on stdin, never on the command line.
duckdns() {  # args: extra query string, e.g. "txt=VALUE" or "txt=x&clear=true"
  local answer
  answer="$(printf 'url = "%s?domains=%s&token=%s&%s"\n' "$API" "$SUB" "$DUCKDNS_TOKEN" "$1" \
    | curl -fsS -m 20 -K -)" || { echo "DuckDNS call failed" >&2; return 1; }
  [ "$(printf '%s' "$answer" | head -1)" = OK ] || { echo "DuckDNS refused the update (answer: $(printf '%s' "$answer" | head -1))" >&2; return 1; }
}

case "${1:-}" in
  auth)     # certbot --manual-auth-hook: CERTBOT_VALIDATION is the TXT value for _acme-challenge.<domain>
    load_token
    : "${CERTBOT_VALIDATION:?run this through certbot}"
    duckdns "txt=${CERTBOT_VALIDATION}"
    sleep "$WAIT"
    ;;
  cleanup)  # certbot --manual-cleanup-hook
    load_token
    duckdns "txt=removed&clear=true" || true
    ;;
  deploy)   # certbot --deploy-hook: runs after every successful issue or renewal
    nginx -t && systemctl reload nginx
    ;;
  issue|renew-test)
    load_token
    command -v certbot >/dev/null || { echo "certbot is not installed (apt install certbot)" >&2; exit 1; }
    email_args=(--register-unsafely-without-email)
    [ -z "${CERTBOT_EMAIL:-}" ] || email_args=(--email "$CERTBOT_EMAIL")
    if [ "$1" = renew-test ]; then exec certbot renew --dry-run; fi
    extra=()
    [ "${2:-}" != --dry-run ] || extra+=(--dry-run)
    for lineage in "posbuzz-duckdns-apex ${SUB}.duckdns.org" "posbuzz-duckdns-wildcard *.${SUB}.duckdns.org"; do
      read -r name domain <<<"$lineage"
      certbot certonly --manual --preferred-challenges dns \
        --manual-auth-hook "$SELF auth" --manual-cleanup-hook "$SELF cleanup" --deploy-hook "$SELF deploy" \
        --cert-name "$name" -d "$domain" --agree-tos --non-interactive "${email_args[@]}" "${extra[@]}"
    done
    ;;
  *) echo "usage: ${0##*/} issue [--dry-run] | renew-test | auth | cleanup | deploy" >&2; exit 2 ;;
esac
