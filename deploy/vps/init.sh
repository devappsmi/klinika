#!/usr/bin/env bash
# Once per server: .env from .env.example with every password and key generated.
# Refuses to overwrite an existing .env (its keys protect existing data).
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f .env ]]; then
  echo ".env already exists — not touching it (its APP_ENCRYPTION_KEY protects existing data)."
  exit 1
fi
hex() { openssl rand -hex "$1"; }
umask 077
sed -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(hex 24)|" \
    -e "s|^UCMS_APP_DB_PASSWORD=.*|UCMS_APP_DB_PASSWORD=$(hex 24)|" \
    -e "s|^UCMS_MIGRATOR_DB_PASSWORD=.*|UCMS_MIGRATOR_DB_PASSWORD=$(hex 24)|" \
    -e "s|^APP_ENCRYPTION_KEY=.*|APP_ENCRYPTION_KEY=$(openssl rand -base64 32)|" \
    -e "s|^PLATFORM_API_KEY=.*|PLATFORM_API_KEY=$(hex 32)|" \
    .env.example > .env
mkdir -p backups
echo "Wrote .env (mode 600). Now pick the address setup in it (UCMS_PUBLIC_URL first), then run: bash deploy.sh"
echo "Keep a copy of .env somewhere safe, apart from this server: APP_ENCRYPTION_KEY is needed to restore."
