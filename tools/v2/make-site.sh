#!/bin/sh
# Builds the whole site as it is at a commit into a folder:   sh tools/v2/make-site.sh <commit or tag> <folder>
# It knows this version and the one before it, so putting an earlier site back is the same step as publishing a new one.
set -eu
top=$(cd "$(dirname "$0")/../.." && pwd); cd "$top"; sha=$(git rev-parse --verify "$1^{commit}"); mkdir -p "$2"; out=$(cd "$2" && pwd); at=$(mktemp -d)/site-source
git worktree add --quiet --detach "$at" "$sha"; trap 'cd "$top"; git worktree remove --force "$at" >/dev/null 2>&1 || true' EXIT; cd "$at"
if [ -f tools/v2/release.mjs ]; then SITE_SHA=$sha node tools/v2/release.mjs "$out"
else
  ${PYTHON:-python3} pipeline/build_site.py --with-key; rm -rf "$out"; mkdir -p "$out"; cp -R site/. "$out"; rm -f "$out/artifact.html"; printf '{"sha":"%s"}\n' "$sha" > "$out/release.json"
fi
