#!/usr/bin/env bash
# REAL restore: replaces the live database with a backup. Everything recorded after that
# backup is lost. Stops the application, restores, migrates (a backup from an older release
# is brought up to date), starts again.
# Usage: ./restore.sh backups/daily/ucms-YYYYMMDD-HHMMSS.dump
set -euo pipefail
cd "$(dirname "$0")"
. ./lib.sh
load_env
dump="${1:?usage: ./restore.sh <backup file>}"
[[ -f "$dump" ]] || { echo "No such file: $dump" >&2; exit 1; }
# The same file as the backup container sees it (the backup folder is mounted at /backups).
backup_dir=$(realpath "${UCMS_BACKUP_DIR:-./backups}")
dump_abs=$(realpath "$dump")
[[ "$dump_abs" == "$backup_dir"/* ]] || { echo "The backup must be inside $backup_dir" >&2; exit 1; }
inside="/backups/${dump_abs#"$backup_dir"/}"
docker compose exec -T backup test -f "$inside" </dev/null || { echo "The backup container cannot see $inside" >&2; exit 1; }
echo "This REPLACES the live database with $(basename "$dump")."
echo "Everything recorded after $(date -r "$dump" '+%Y-%m-%d %H:%M') will be lost."
read -r -p "Type RESTORE to continue: " answer
[[ "$answer" == RESTORE ]] || { echo "Cancelled."; exit 1; }
# The current state first, in case this was the wrong file.
safety=$(bash ./backup-now.sh | sed -n 's/^backup: ok \(ucms-[0-9-]*\.dump\).*/\1/p')
echo "Safety backup of the current state: backups/daily/$safety"
docker compose stop proxy web api
if ! docker compose exec -T backup sh /scripts/restore-into.sh "$inside" ucms </dev/null; then
  echo "!! The restore failed; the application stays stopped (the database may be incomplete)." >&2
  echo "!! To return to the state before this attempt: ./restore.sh backups/daily/$safety" >&2
  exit 1
fi
bash ./deploy.sh --no-build
