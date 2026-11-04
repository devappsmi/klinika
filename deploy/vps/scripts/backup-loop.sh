#!/bin/sh
# Runs inside the `backup` container: one backup a day at BACKUP_HOUR (container TZ).
set -eu
echo "backup: daily at ${BACKUP_HOUR}:00 ${TZ:-UTC}, keeping ${BACKUP_KEEP_DAILY} daily + ${BACKUP_KEEP_WEEKLY} weekly"
while :; do
  now=$(date +%s)
  next=$(date -d "today ${BACKUP_HOUR}:00" +%s)
  [ "$next" -le "$now" ] && next=$(date -d "tomorrow ${BACKUP_HOUR}:00" +%s)
  sleep $((next - now))
  # A failed night is logged and retried the next night; the container keeps running.
  sh /scripts/backup.sh || echo "backup: FAILED at $(date -Iseconds)" >&2
done
