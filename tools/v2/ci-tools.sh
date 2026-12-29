#!/bin/sh
# What GitHub's computer needs besides Node: esbuild for the build, Playwright's driver for the Chrome that is already there. Both are pinned.
set -eu
to=${RUNNER_TEMP:-/tmp}/map-tools; mkdir -p "$to"; npm install --silent --no-audit --no-fund --no-save --prefix "$to" esbuild@0.28.2 playwright@1.65.0
echo "ESBUILD=$to/node_modules/.bin/esbuild" >> "${GITHUB_ENV:-/dev/stdout}"; echo "NODE_PATH=$to/node_modules" >> "${GITHUB_ENV:-/dev/stdout}"
