#!/bin/sh
# One backup of the whole UCMS database (every clinic), run as the superuser so row-level
# security does not filter it. Written under a temporary name, checked readable with
# pg_restore --list, checksummed, then renamed; old ones pruned. Runs in the `backup` container.
set -eu
umask 077
stamp=$(date +%Y%m%d-%H%M%S)
daily=/backups/daily
weekly=/backups/weekly
mkdir -p "$daily" "$weekly"
start=$(date +%s)

# A failed run must not leave its partial dump behind (prune only sees finished *.dump files):
# remove leftovers of earlier runs, and this run's own on any exit.
rm -f "$daily"/ucms-*.dump.partial
trap 'rm -f "$daily/ucms-$stamp.dump.partial"' EXIT

pg_dump -d ucms -Fc -Z 6 -f "$daily/ucms-$stamp.dump.partial"
pg_restore --list "$daily/ucms-$stamp.dump.partial" > /dev/null
mv "$daily/ucms-$stamp.dump.partial" "$daily/ucms-$stamp.dump"
# Roles without their passwords (bootstrap sets those from .env): for reference on a new server.
pg_dumpall --globals-only --no-role-passwords > "$daily/globals-$stamp.sql"
(cd "$daily" && sha256sum "ucms-$stamp.dump" > "ucms-$stamp.dump.sha256")

# Sundays are also kept as weekly backups.
if [ "$(date +%u)" = 7 ]; then
  cp "$daily/ucms-$stamp.dump" "$daily/ucms-$stamp.dump.sha256" "$weekly/"
fi

prune() { # dir keep
  ls -1t "$1"/ucms-*.dump 2>/dev/null | tail -n +$(($2 + 1)) | while read -r f; do
    rm -f "$f" "$f.sha256" "$(dirname "$f")/globals-$(basename "$f" .dump | sed 's/^ucms-//').sql"
  done
}
prune "$daily" "$BACKUP_KEEP_DAILY"
prune "$weekly" "$BACKUP_KEEP_WEEKLY"

size=$(du -h "$daily/ucms-$stamp.dump" | cut -f1)
echo "backup: ok ucms-$stamp.dump ($size, $(( $(date +%s) - start ))s)"
