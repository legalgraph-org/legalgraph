#!/usr/bin/env bash
# Unpacks the artifact site-build: the static assets into <source>/site/dist, where its wrangler.jsonc
# expects them, the rest into a temporary folder. Prints where everything is, as NAME=value lines.
#   unpack-build.sh <artifact folder> <source checkout>
set -euo pipefail
artifact="$(realpath "$1")" source="$(realpath "$2")"
(cd "$artifact" && sha256sum --check --quiet site-build.tar.zst.sha256)
build="$(mktemp -d)"
tar --zstd -xf "$artifact/site-build.tar.zst" -C "$build"
rm -rf "$source/site/dist"
mv "$build/dist" "$source/site/dist"
echo "BUILD_FILES=$build/dist-r2"
echo "MANIFEST=$build/manifest.json"
echo "CHANGED=$artifact/changed-paths.txt"
echo "CONFIG=$source/site/wrangler.jsonc"
