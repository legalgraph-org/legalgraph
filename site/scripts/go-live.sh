#!/usr/bin/env bash
# Red/Black, second half: puts a Worker version live, checks legalgraph.org, and
# switches back to the version that was live if the check fails.
# Run in site/. Environment:
#   VERSION_ID  the Worker version to put live
#   COMMIT      the commit it was built from; "-" for a version from before the files moved to R2
#   MANIFEST    its manifest; empty for such a version
#   CHANGED     optional: a file of added and changed paths, 50 of which are checked too
#   CONFIG      its wrangler.jsonc
# and the Cloudflare and R2 credentials.
set -euo pipefail

site_url="https://legalgraph.org"
wrangler() { node_modules/.bin/wrangler "$@" --config "$CONFIG"; }
deploy() { wrangler versions deploy "$1@100%" --yes --message "$2"; }

check() {
  local files="$MANIFEST" options=()
  if [[ -n "$files" ]]; then
    options+=(--wait-build "$COMMIT")
  else
    files="$(mktemp)"
    echo '{"files": {}}' > "$files"
  fi
  if [[ -n "${CHANGED:-}" ]]; then
    options+=(--paths "$CHANGED" --max-paths 50)
  fi
  # --identity: Cloudflare may change bodies on legalgraph.org; the candidate check compared the bytes.
  bun scripts/url-parity.ts "$site_url" "$files" --identity --report "${REPORT:-/dev/null}" "${options[@]+"${options[@]}"}"
}

# Asked of Cloudflare rather than read from deployed.log: it also knows of rollbacks made in the dashboard.
previous="$(wrangler deployments status --json | jq -er '.versions | max_by(.percentage) | .version_id')"
echo "Live now: $previous"

if deploy "$VERSION_ID" "$COMMIT" && check; then
  if ! bun scripts/r2-manifest.ts log "$COMMIT" "$VERSION_ID"; then
    echo "::error::$VERSION_ID is live and works, but is not in deployed.log, so garbage collection does not know of it. Run site-ops, mode switch-version, with this version to record it."
    exit 1
  fi
  echo "✔ $VERSION_ID is live"
  exit 0
fi

if [[ "$previous" == "$VERSION_ID" ]]; then
  echo "::error::$VERSION_ID was already live and fails the check."
  exit 1
fi
echo "::error::$VERSION_ID fails on $site_url. Switching back to $previous."
deploy "$previous" "Automatic rollback from $VERSION_ID" || {
  echo "::error::The rollback failed as well: $site_url may be broken. Put $previous live in the Cloudflare dashboard."
}
exit 1
