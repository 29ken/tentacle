#!/bin/sh
# Bundle the TS harness (esbuild JS API — see build.mjs), then run it with node.
set -e
cd "$(dirname "$0")"
node build.mjs
exec node .build/run.mjs "$@"
