#!/usr/bin/env bash
# Compares a build with what is in production: the manifest of the latest site-* GitHub release.
#   compare-with-production.sh <manifest.json> <output folder>
# writes manifest-diff.md and changed-paths.txt (for url-parity.ts) into the folder. Run in site/; needs gh.
set -euo pipefail
manifest="$1" out="$2"
previous="$(mktemp -d)/manifest.json"

tag="$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" \
  --jq '.[] | select(.draft | not) | select(.tag_name | startswith("site-")) | [.published_at, .tag_name] | @tsv' |
  sort | tail -n 1 | cut -f 2)"
if [[ -n "$tag" ]]; then
  gh release download "$tag" --repo "$GITHUB_REPOSITORY" --pattern manifest.json --output "$previous"
else
  echo '{"files": {}}' > "$previous"
fi
status=0
bun scripts/manifest-diff.ts "$previous" "$manifest" --name "${tag:-nothing (there is no production release yet)}" \
  --report "$out/manifest-diff.md" --paths "$out/changed-paths.txt" || status=$?
cat "$out/manifest-diff.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit "$status"
