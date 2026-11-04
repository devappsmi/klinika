#!/usr/bin/env bash
# =============================================================================
# Deploy gate (WS-6 · hnv): refuse any image that is not
#   1. pinned by digest (tags are mutable — what was verified must be what runs), and
#   2. signed by THIS repository's CI workflow on main (Sigstore keyless: the signing
#      certificate's identity is the workflow file + ref, issued via GitHub OIDC).
#
#   UCMS_SIGNER_REPO=syntech/ucms scripts/verify-image.sh ghcr.io/syntech/ucms-api@sha256:…
#
# Every deploy (staging, production) runs this first and stops on a non-zero exit.
#
# Key mode, for air-gapped registries or a local demo only:
#   COSIGN_PUBLIC_KEY=cosign.pub [UCMS_VERIFY_OFFLINE=1] scripts/verify-image.sh <ref>
# UCMS_VERIFY_OFFLINE=1 skips the transparency-log check and is refused in keyless mode.
#
# Uses `cosign` from PATH, or the official image (pinned) through docker when absent.
# =============================================================================
set -euo pipefail

ref="${1:-}"
if [[ -z "$ref" ]]; then
  echo "usage: $0 <registry/repository@sha256:digest>" >&2
  exit 64
fi
if [[ ! "$ref" =~ @sha256:[0-9a-f]{64}$ ]]; then
  echo "REFUSED: $ref is not pinned by digest — deploy by @sha256:…, never by tag" >&2
  exit 2
fi

COSIGN_IMAGE="${COSIGN_IMAGE:-gcr.io/projectsigstore/cosign:v3.1.4}"
cosign_run() {
  if command -v cosign >/dev/null 2>&1; then
    cosign "$@"
  else
    local mounts=() args=("$@") key="${COSIGN_PUBLIC_KEY:-}" i
    if [[ -n "$key" ]]; then
      mounts=(-v "$(cd "$(dirname "$key")" && pwd)/$(basename "$key"):/key.pub:ro")
      for i in "${!args[@]}"; do
        if [[ "${args[i]}" == "$key" ]]; then args[i]=/key.pub; fi
      done
    fi
    if [[ -d "${HOME}/.docker" ]]; then mounts+=(-v "${HOME}/.docker:/home/nonroot/.docker:ro"); fi
    docker run --rm --network host "${mounts[@]}" "$COSIGN_IMAGE" "${args[@]}"
  fi
}

verify=(verify)
if [[ -n "${COSIGN_PUBLIC_KEY:-}" ]]; then
  verify+=(--key "$COSIGN_PUBLIC_KEY")
  [[ "${UCMS_VERIFY_OFFLINE:-0}" == "1" ]] && verify+=(--insecure-ignore-tlog=true)
  mode="key $(basename "$COSIGN_PUBLIC_KEY")"
else
  if [[ "${UCMS_VERIFY_OFFLINE:-0}" == "1" ]]; then
    echo "REFUSED: UCMS_VERIFY_OFFLINE is only allowed with COSIGN_PUBLIC_KEY" >&2
    exit 2
  fi
  repo="${UCMS_SIGNER_REPO:?set UCMS_SIGNER_REPO=<owner>/<repo> — the repository whose CI signs images}"
  # Escape regex metacharacters in the repository name (single quotes are intended).
  # shellcheck disable=SC2016
  repo_re="$(printf '%s' "$repo" | sed 's/[.[\*^$()+?{}|]/\\&/g')"
  verify+=(
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
    --certificate-identity-regexp "^https://github\\.com/${repo_re}/\\.github/workflows/ci\\.yml@refs/heads/main$"
  )
  mode="keyless ${repo} ci.yml@main"
fi

if out="$(cosign_run "${verify[@]}" "$ref" 2>&1)"; then
  echo "VERIFIED ($mode): $ref"
else
  echo "REFUSED: no valid signature ($mode) for $ref" >&2
  printf '%s\n' "$out" | tail -3 | sed 's/^/  cosign: /' >&2
  exit 1
fi
