#!/usr/bin/env bash
# Starts the production stack and checks what a visitor can reach and what must stay closed.
# Run from anywhere; it reads API_DOMAIN from the environment or deploy/.env. Stops at the first failure.
set -euo pipefail
cd "$(dirname "$0")"

API_DOMAIN="${API_DOMAIN:-$(sed -n 's/^API_DOMAIN=//p' .env 2>/dev/null || true)}"
[ -n "$API_DOMAIN" ] || { echo "FAIL  API_DOMAIN is set neither in the environment nor in deploy/.env"; exit 1; }

pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; exit 1; }

up_log="$(docker compose up -d --wait 2>&1)" || { echo "$up_log" | tail -15; docker compose ps --all; fail "the stack did not become healthy"; }
pass "every service passed its health check"

# Caddy signs a `localhost` certificate with its own CA; trusting that root keeps the TLS check real, unlike curl -k.
curl_args=(--silent --max-time 10 --output /dev/null --write-out '%{http_code}')
if [ "$API_DOMAIN" = localhost ]; then
  root="$(mktemp)"
  trap 'rm -f "$root"' EXIT
  docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$root" >/dev/null 2>&1 || fail "could not read Caddy's local root certificate"
  curl_args+=(--cacert "$root")
fi

# The certificate is issued a moment after Caddy's admin API answers, so the first requests may fail.
code=000
for _ in 1 2 3 4 5 6 7 8 9 10; do
  code="$(curl "${curl_args[@]}" "https://$API_DOMAIN/health" || true)"
  [ "$code" = 200 ] && break
  sleep 1
done
[ "$code" = 200 ] || fail "https://$API_DOMAIN/health answered $code, expected 200"
pass "https://$API_DOMAIN/health answered 200 through Caddy"

code="$(curl "${curl_args[@]}" "https://$API_DOMAIN/metrics" || true)"
[ "$code" != 200 ] || fail "https://$API_DOMAIN/metrics answered 200: metrics are reachable from outside"
pass "https://$API_DOMAIN/metrics did not answer 200 (got $code)"

# PostgreSQL, Redis, the metrics port, the api's own port and Caddy's admin API must not be published.
# A development machine may run its own PostgreSQL or Redis, so an answering port fails only when this stack publishes it.
published="$(docker compose ps --format '{{.Ports}}')"
for port in 5432 6379 9464 3001 2019; do
  if grep -q ":$port->" <<<"$published"; then
    fail "a service of the stack publishes port $port"
  fi
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "NOTE  127.0.0.1:$port answers, but not from this stack: another program on this machine owns it"
  else
    pass "127.0.0.1:$port does not answer"
  fi
done

# Caddy logs "HTTP/3 skipped" for port 80 even with HTTP/3 off; only the "enabling ... listener" line means it is on.
# Read into a variable first: with pipefail, `grep -q` ending the pipe early would make a match look like no match.
caddy_log="$(docker compose logs caddy 2>&1)"
if grep -q 'enabling HTTP/3 listener' <<<"$caddy_log"; then
  fail "Caddy started an HTTP/3 listener"
fi
pass "Caddy started no HTTP/3 listener"
