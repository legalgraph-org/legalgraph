#!/usr/bin/env bash
# Red/Black, first half: makes a build the candidate. Adds its files to R2, uploads
# it as a Worker version that serves no traffic, and checks it at that version's own address.
# Nothing on legalgraph.org changes.
#
# A version already uploaded from the same commit (by a push to the test branch, say) is reused, so the
# version promoted later is the very one that was looked at. So is one uploaded from SAME_TREE: a commit
# with exactly the same files, such as the commit of test that a pull request merged into main. The
# version keeps the commit it was built from (its message and BUILD_ID), printed as build_commit.
#
# Run in site/. Environment: COMMIT, SAME_TREE (optional), BUILD_FILES, MANIFEST, CHANGED, CONFIG (from unpack-build.sh);
# FULL=true to allow more than 50,000 uploads; the Cloudflare and R2 credentials; CF_ACCESS_CLIENT_ID and
# CF_ACCESS_CLIENT_SECRET, the service token that gets past Cloudflare Access to the version's address.
set -euo pipefail

alias_name="candidate"
wrangler() { node_modules/.bin/wrangler "$@" --config "$CONFIG"; }
api() {
  curl --fail --silent --show-error --retry 3 \
    --header @<(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN") \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID$1"
}
output() {
  echo "$1=$2"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "$1=$2" >> "$GITHUB_OUTPUT"; fi
}

options=()
if [[ "${FULL:-}" == true ]]; then options+=(--full); fi
bun scripts/r2-upload.ts "$MANIFEST" "$BUILD_FILES" "${options[@]+"${options[@]}"}"
bun scripts/r2-manifest.ts put "$MANIFEST" "$COMMIT"

worker="$(sed -n 's/^  "name": "\(.*\)",$/\1/p' "$CONFIG" | head -n 1)"
# The deploy sets each version's message to its commit.
found="$(api "/workers/scripts/$worker/versions?deployable=true" |
  jq -r --arg commit "$COMMIT" --arg same "${SAME_TREE:-$COMMIT}" '[.result.items[] |
    select(.annotations["workers/message"] | IN($commit, $same))] | sort_by(.metadata.created_on) | last |
    if . then "\(.id) \(.annotations["workers/message"])" else "" end')"
build_commit="$COMMIT"
if [[ -n "$found" ]]; then
  read -r version build_commit <<< "$found"
  echo "Version $version was uploaded from $build_commit before: checking that one again"
else
  export WRANGLER_OUTPUT_FILE_PATH
  WRANGLER_OUTPUT_FILE_PATH="$(mktemp)"
  wrangler versions upload --var "BUILD_ID:$COMMIT" --message "$COMMIT" --preview-alias "$alias_name"
  version="$(jq -er 'select(.type == "version-upload") | .version_id' "$WRANGLER_OUTPUT_FILE_PATH")"
fi
suffix="$(api "/workers/workers/$worker" | jq -er '.result.subdomain.preview_url_suffix')"
output version_id "$version"
output build_commit "$build_commit"
output url "https://${version:0:8}$suffix"
output alias_url "https://$alias_name$suffix"

# At most 10,000 changed files: one deploy must not use up the 100,000 Worker requests a day.
bun scripts/url-parity.ts "https://${version:0:8}$suffix" "$MANIFEST" --wait-build "$build_commit" \
  --paths "$CHANGED" --max-paths 10000 --sample 500 --report "${REPORT:-/dev/null}"
