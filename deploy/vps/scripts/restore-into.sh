#!/bin/sh
# Restores a dump into database $2 (created fresh, owned by ucms_migrator), then prints row
# counts of the core tables. Runs in the `backup` container (superuser). Used by
# ../restore-drill.sh (a scratch database) and ../restore.sh (the live one, app stopped).
set -eu
dump="$1"
target="$2"
[ -f "$dump" ] || { echo "restore: no such file $dump" >&2; exit 1; }
if [ -f "$dump.sha256" ]; then
  (cd "$(dirname "$dump")" && sha256sum -c "$(basename "$dump").sha256" > /dev/null) || { echo "restore: checksum mismatch for $dump" >&2; exit 1; }
fi
start=$(date +%s)
psql -v ON_ERROR_STOP=1 -q -d postgres -c "DROP DATABASE IF EXISTS \"$target\" WITH (FORCE)" -c "CREATE DATABASE \"$target\" OWNER ucms_migrator"
pg_restore -d "$target" --exit-on-error "$dump"
secs=$(( $(date +%s) - start ))
echo "restore: $(basename "$dump") → $target in ${secs}s"
psql -q -d "$target" -At -F ' ' -c "
  select 'clinics', count(*) from organization union all
  select 'patients', count(*) from patient union all
  select 'encounters', count(*) from encounter union all
  select 'invoices', count(*) from invoice union all
  select 'payments', count(*) from payment union all
  select 'audit_events', count(*) from audit_event union all
  select 'migrations', count(*) from schema_migrations"
