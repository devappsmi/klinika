#!/usr/bin/env bash
# A backup now, besides the nightly one (before an update, before a risky change).
set -euo pipefail
cd "$(dirname "$0")"
docker compose exec -T backup sh /scripts/backup.sh </dev/null
