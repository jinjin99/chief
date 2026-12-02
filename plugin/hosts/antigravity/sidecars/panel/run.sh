#!/bin/sh
# chief 的 sidecar：用 chief 引擎装好的 node 和 tsx 跑 ../../main.ts（引擎由 plugin/setup.sh 装）。
DIR=$(cd "$(dirname "$0")" && pwd -P)
BIN="${CHIEF_HOME:-$HOME/chief/data}/bin/chief"
[ -f "$BIN" ] || { echo "chief 引擎还没装：先在终端跑 plugin/setup.sh"; exit 1; }
NODE=$(sed -n 's/^exec "\([^"]*\)".*/\1/p' "$BIN")
TSX=$(sed -n 's/.*--import "\([^"]*\)".*/\1/p' "$BIN")
[ -x "$NODE" ] || { echo "找不到 chief 引擎用的 node：重跑一遍 plugin/setup.sh"; exit 1; }
TSX_TSCONFIG_PATH="$DIR/../../../web/tsconfig.json" exec "$NODE" --import "$TSX" "$DIR/../../main.ts"
