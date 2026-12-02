#!/bin/sh
# chief 的 sidecar：用 chief 引擎装好的 node 和 tsx 跑 chief 插件里的 hosts/antigravity/main.ts（引擎由 plugin/setup.sh 装）。
# CHIEF_PLUGIN 是 chief 插件目录（install.sh 写进 sidecar.json 的 env）；没写就按这份脚本在仓库里的位置算。
DIR=$(cd "$(dirname "$0")" && pwd -P)
PLUGIN="${CHIEF_PLUGIN:-$DIR/../../../..}"
BIN="${CHIEF_HOME:-$HOME/chief/data}/bin/chief"
[ -f "$BIN" ] || { echo "chief 引擎还没装：先在终端跑 plugin/setup.sh"; exit 1; }
NODE=$(sed -n 's/^exec "\([^"]*\)".*/\1/p' "$BIN")
TSX=$(sed -n 's/.*--import "\([^"]*\)".*/\1/p' "$BIN")
[ -x "$NODE" ] || { echo "找不到 chief 引擎用的 node：重跑一遍 plugin/setup.sh"; exit 1; }
TSX_TSCONFIG_PATH="$PLUGIN/hosts/web/tsconfig.json" exec "$NODE" --import "$TSX" "$PLUGIN/hosts/antigravity/main.ts"
