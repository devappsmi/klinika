#!/usr/bin/env bash
# Build the images from this checkout, keep the running ones as :previous, then
# bootstrap → migrate → api → web → proxy, and wait until the site answers.
# Usage: ./deploy.sh [--no-build]
set -euo pipefail
cd "$(dirname "$0")"
[[ -f .env ]] || { echo "No .env — run ./init.sh first." >&2; exit 1; }
. ./lib.sh
load_env
dc() { docker compose "$@"; }

if [[ "${1:-}" != "--no-build" ]]; then
  for img in ucms-api ucms-web; do
    docker image inspect "$img:current" > /dev/null 2>&1 && docker image tag "$img:current" "$img:previous"
  done
  echo "== building images (a few minutes; the web build needs ~2 GB RAM)"
  dc build db-bootstrap web
fi

echo "== checking the proxy configuration"
# A bad UCMS_ALLOW_FROM / UCMS_TRUSTED_PROXIES / UCMS_SITE_ADDRESS would leave Caddy restarting
# while the rest looks healthy: refuse before anything is replaced.
validate_log=$(mktemp)
if ! dc run --rm --no-deps -T proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null > "$validate_log" 2>&1; then
  echo "!! the proxy configuration is invalid (check UCMS_SITE_ADDRESS, UCMS_ALLOW_FROM, UCMS_TRUSTED_PROXIES in .env):" >&2
  { grep -iE 'error|invalid' "$validate_log" || cat "$validate_log"; } | tail -5 >&2
  rm -f "$validate_log"
  exit 1
fi
rm -f "$validate_log"

echo "== database, migrations, application"
# `up` fails when a one-shot job fails; keep going so the job's own logs are shown below.
up_status=0
dc up -d --remove-orphans || up_status=$?
# The one-shot jobs must have succeeded; compose already waited for them before starting the API.
for job in db-bootstrap db-migrate; do
  code=$(docker inspect -f '{{.State.ExitCode}}' "$(dc ps -a -q "$job")")
  if [[ "$code" != 0 ]]; then
    echo "!! $job failed (exit $code):" >&2
    dc logs --no-log-prefix "$job" | tail -30 >&2
    exit 1
  fi
done
if [[ "$up_status" != 0 ]]; then
  echo "!! docker compose up failed (exit $up_status) — see: docker compose logs" >&2
  exit "$up_status"
fi

echo "== waiting for the site"
for _ in $(seq 1 60); do
  if dc exec -T api node -e "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" </dev/null 2>/dev/null \
     && [[ "$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q web)")" == healthy ]]; then
    dc ps --format 'table {{.Service}}\t{{.Status}}'
    dc logs --no-log-prefix db-migrate | tail -1
    echo "== up: ${UCMS_PUBLIC_URL}"
    exit 0
  fi
  sleep 2
done
echo "!! not healthy after 2 minutes — see: docker compose logs api web proxy" >&2
exit 1
