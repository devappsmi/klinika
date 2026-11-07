#!/usr/bin/env bash
# Update this server from GitHub's `main` and redeploy. The server follows `main` only:
# whatever branch the checkout is on, it ends on main at origin/main (fast-forward only, so a
# local edit that diverged is reported, never silently merged).
# Usage: bash update.sh [--no-build]      (flags go on to deploy.sh)
# Take a backup first when the update carries a migration:  bash backup-now.sh
set -euo pipefail
cd "$(dirname "$0")"
top=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "!! this folder is not a git checkout. Clone it: git clone https://github.com/devappsmi/klinika.git" >&2
  exit 1
}
git -C "$top" fetch origin main
current=$(git -C "$top" rev-parse --abbrev-ref HEAD)
if [[ "$current" != main ]]; then
  echo "== switching from '$current' to main"
  git -C "$top" checkout main
fi
git -C "$top" pull --ff-only origin main
echo "== now at: $(git -C "$top" log --oneline -1)"
exec bash ./deploy.sh "$@"
