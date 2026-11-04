#!/usr/bin/env bash
# Back to the images that ran before the last ./deploy.sh. The database is NOT rolled back:
# migrations are forward-only and each one stays compatible with the previous release
# (expand/contract), so the previous application runs on the newer schema.
set -euo pipefail
cd "$(dirname "$0")"
for img in ucms-api ucms-web; do
  docker image inspect "$img:previous" > /dev/null 2>&1 || { echo "No $img:previous image to go back to." >&2; exit 1; }
done
for img in ucms-api ucms-web; do
  docker image tag "$img:current" "$img:rolledback" 2>/dev/null || true
  docker image tag "$img:previous" "$img:current"
done
docker compose up -d --no-build --force-recreate api web
echo "Rolled back to the previous images (the ones replaced are tagged :rolledback)."
