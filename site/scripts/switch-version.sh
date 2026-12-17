#!/usr/bin/env bash
# Puts any earlier or later Worker version live (go-live.sh): a rollback, or a candidate promoted by hand.
# First checks that R2 still has every file of its manifest. Run in site/.
# Environment: VERSION_ID, or empty for the version that was live before the live one; the credentials.
set -euo pipefail
export CONFIG="wrangler.jsonc"
wrangler() { node_modules/.bin/wrangler "$@" --config "$CONFIG"; }

if [[ -z "${VERSION_ID:-}" ]]; then
  live="$(wrangler deployments status --json | jq -er '.versions | max_by(.percentage) | .version_id')"
  VERSION_ID="$(bun scripts/r2-manifest.ts previous "$live")"
fi
[[ "$VERSION_ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "::error::version_id must be a Worker version's ID"; exit 1; }
export VERSION_ID

# The deploy sets the version's message to its commit. A version without one is from before the files moved to R2.
COMMIT="$(wrangler versions view "$VERSION_ID" --json | jq -r '.annotations["workers/message"] // ""')"
if [[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
  MANIFEST="$(mktemp)"
  bun scripts/r2-manifest.ts get "$COMMIT" "$MANIFEST"
else
  echo "$VERSION_ID has its files as static assets; nothing to check in R2"
  COMMIT="-" MANIFEST=""
fi
export COMMIT MANIFEST
exec scripts/go-live.sh
