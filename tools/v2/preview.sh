#!/bin/sh
# Puts the rebuild's page together from links (nothing is copied) in out/ and serves it at http://localhost:8765
#   sh tools/v2/preview.sh          sh tools/v2/preview.sh --only-build     (a preview that is already running picks it up)
cd "$(dirname "$0")/../.." && mkdir -p out && cd out && for f in ../app/*; do ln -sfn "$f" .; done && rm -f fonts/fonts && ln -sfn ../design/out/bare.json . && cd .. && node tools/v2/page.mjs out && [ "$1" != --only-build ] && exec node tools/v2/serve.mjs out "${1:-8765}" --cache=no
exit 0
