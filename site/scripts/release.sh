#!/usr/bin/env bash
# Keeps a deployed build as the GitHub release site-<date>-<commit>, and drops the archives of old ones.
#   release.sh <folder with dist, dist-r2 and manifest.json> <manifest-diff.md>
# Environment: COMMIT, VERSION_ID, GITHUB_REPOSITORY, GH_TOKEN (contents: write).
set -euo pipefail
build="$1" diff="$2"
keep_archives=30
part_bytes="${PART_BYTES:-1992294400}" # 1.9 GiB; GitHub takes 2 GiB per file

files="$(mktemp -d)"
cp "$build/manifest.json" "$files/"
tar --zstd -cf "$files/site-shell.tar.zst" -C "$build" dist
tar --zstd -cf "$files/site-data.tar.zst" -C "$build" dist-r2
if (($(wc -c < "$files/site-data.tar.zst") > part_bytes)); then
  split -b "$part_bytes" -d -a 2 "$files/site-data.tar.zst" "$files/site-data.tar.zst.part-"
  rm "$files/site-data.tar.zst"
fi
(cd "$files" && sha256sum -- * > SHA256SUMS)

notes="$(mktemp)"
{
  echo "The build of legalgraph.org deployed from $COMMIT. Not a release of the software."
  echo
  echo "Worker version: \`$VERSION_ID\`"
  echo
  cat "$diff"
} > "$notes"

export GH_REPO="$GITHUB_REPOSITORY"
tag="site-$(date -u +%Y%m%d)-${COMMIT:0:7}"
if gh release view "$tag" > /dev/null 2>&1; then # this job is run again
  gh release upload "$tag" --clobber "$files"/*
  gh release edit "$tag" --notes-file "$notes"
else
  gh release create "$tag" --target "$COMMIT" --title "$tag" --notes-file "$notes" --latest=false "$files"/*
fi

gh api --paginate "repos/$GITHUB_REPOSITORY/releases" \
  --jq '.[] | select(.draft | not) | select(.tag_name | startswith("site-")) | .published_at + "\t" + .tag_name + "\t" + (.assets[].name | select(test("^site-(shell|data)\\.tar\\.zst")))' |
  sort -r | awk -F '\t' -v keep="$keep_archives" '!($2 in seen) { seen[$2]; n++ } n > keep { print $2 "\t" $3 }' |
  while IFS=$'\t' read -r old asset; do
    echo "Removing $asset from $old"
    gh release delete-asset "$old" "$asset" --yes
  done
