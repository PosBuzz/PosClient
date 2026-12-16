#!/usr/bin/env bash
# D-141: run on the VPS as root. Uses the existing certbot timer, never changes DNS A records or old lineages.
# Create a token in Cloudflare with Zone:DNS:Edit and Zone:Read, restricted to posbuzz.xyz and posbuzz.cloud.
# Install: sudo install -m 755 deploy/ops/cloudflare-wildcard-cert.sh /usr/local/sbin/posbuzz-cloudflare-cert
# Place it with: read -rs TOKEN; printf '%s\n' "$TOKEN" | sudo posbuzz-cloudflare-cert credentials; unset TOKEN
# The token goes over stdin, never as an argument. The script never creates a global API key or prints credentials.
set -euo pipefail
CREDENTIALS=/etc/posbuzz/cloudflare.ini
case "${1:-}" in
  help|--help|-h|'')
    echo 'Usage: posbuzz-cloudflare-cert credentials | issue staging|production|all [--dry-run] | renew-test staging|production|all'
    exit 0 ;;
  credentials|issue|renew-test) ;;
  *) echo 'Unknown command (use --help).' >&2; exit 2 ;;
esac
[ "$(id -u)" = 0 ] || { echo 'Run as root.' >&2; exit 1; }
if [ "$1" = credentials ]; then
  [ "$#" = 1 ] || { echo 'credentials takes its token on stdin only.' >&2; exit 2; }
  [ ! -e "$CREDENTIALS" ] && [ ! -L "$CREDENTIALS" ] || { echo 'Credentials already exist; leaving them unchanged.' >&2; exit 1; }
  IFS= read -r token
  [[ "$token" =~ ^[A-Za-z0-9_-]+$ ]] || { echo 'Invalid token format.' >&2; exit 1; }
  umask 077
  install -d -o root -g root -m 700 /etc/posbuzz
  ( set -o noclobber; printf 'dns_cloudflare_api_token = %s\n' "$token" > "$CREDENTIALS" )
  unset token
  chown root:root "$CREDENTIALS"
  chmod 600 "$CREDENTIALS"
  exit 0
fi
case "${2:-}" in
  staging) zones=(cloud) ;;
  production) zones=(xyz) ;;
  all) zones=(cloud xyz) ;;
  *) echo 'Choose staging, production or all.' >&2; exit 2 ;;
esac
extra=(--keep-until-expiring)
if [ "$1" = issue ]; then
  case "${3:-}" in
    '') [ "$#" = 2 ] || exit 2 ;;
    --dry-run) [ "$#" = 3 ] || exit 2; extra+=(--dry-run) ;;
    *) echo 'Only --dry-run is accepted.' >&2; exit 2 ;;
  esac
else
  [ "$#" = 2 ] || exit 2
fi
[ -f "$CREDENTIALS" ] && [ ! -L "$CREDENTIALS" ] || { echo 'Install the scoped credentials first.' >&2; exit 1; }
[ "$(stat -c '%a:%u' "$CREDENTIALS")" = 600:0 ] || { echo 'Credentials must be owned by root with mode 600.' >&2; exit 1; }
for zone in "${zones[@]}"; do
  name="posbuzz-storefront-$zone"
  if [ "$1" = issue ]; then
    certbot certonly --non-interactive --agree-tos \
      --cert-name "$name" --dns-cloudflare --dns-cloudflare-credentials "$CREDENTIALS" \
      --dns-cloudflare-propagation-seconds 30 \
      -d "*.storefront.posbuzz.$zone" -d "storefront.posbuzz.$zone" \
      --deploy-hook 'nginx -t && systemctl reload nginx' "${extra[@]}"
  else
    certbot renew --dry-run --no-random-sleep-on-renew --run-deploy-hooks --cert-name "$name"
  fi
done
