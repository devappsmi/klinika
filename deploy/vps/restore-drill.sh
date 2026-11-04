#!/usr/bin/env bash
# Restore drill (gate G-5): restores a backup into a SCRATCH database next to the live one,
# prints how long it took (RTO) and what it holds, then drops it. The live data is not touched.
# Usage: ./restore-drill.sh [backups/daily/ucms-YYYYMMDD-HHMMSS.dump]   (default: the latest)
set -euo pipefail
cd "$(dirname "$0")"
. ./lib.sh
load_env
dump="${1:-$(ls -1t "${UCMS_BACKUP_DIR:-./backups}"/daily/ucms-*.dump 2>/dev/null | head -1)}"
[[ -n "$dump" && -f "$dump" ]] || { echo "No backup found — run ./backup-now.sh first." >&2; exit 1; }
# The same file as the backup container sees it (the backup folder is mounted at /backups).
backup_dir=$(realpath "${UCMS_BACKUP_DIR:-./backups}")
dump_abs=$(realpath "$dump")
[[ "$dump_abs" == "$backup_dir"/* ]] || { echo "The backup must be inside $backup_dir" >&2; exit 1; }
inside="/backups/${dump_abs#"$backup_dir"/}"
docker compose exec -T backup test -f "$inside" </dev/null || { echo "The backup container cannot see $inside" >&2; exit 1; }
age=$(( ($(date +%s) - $(stat -c %Y "$dump")) / 60 ))
echo "== drill with $(basename "$dump") (taken ${age} min ago = the data a failure now would lose: RPO)"
docker compose exec -T backup sh /scripts/restore-into.sh "$inside" ucms_restore_drill </dev/null
echo "== live database, for comparison"
docker compose exec -T backup psql -q -d ucms -At -F ' ' -c "select 'clinics', count(*) from organization union all select 'patients', count(*) from patient union all select 'invoices', count(*) from invoice" </dev/null
docker compose exec -T backup psql -q -d postgres -c 'DROP DATABASE ucms_restore_drill WITH (FORCE)' </dev/null
echo "== drill done: write down the restore time (RTO) and the backup age (RPO)."
