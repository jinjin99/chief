#!/bin/sh
# 把 chief 装进 Antigravity：插件链到 ~/.gemini/config/plugins/chief，打开它的 sidecar（面板 + 替主会话听新消息）。
# 先要装好 chief 引擎（plugin/setup.sh），Antigravity 里要有一个开在 ~/chief 的项目（新会话开在它里面）。
set -eu
DIR=$(cd "$(dirname "$0")" && pwd -P)
CONF="$HOME/.gemini/config"
BIN="${CHIEF_HOME:-$HOME/chief/data}/bin/chief"
[ -d "$CONF" ] || { echo "没找到 Antigravity 的配置目录 $CONF：先装 Antigravity 并打开一次"; exit 1; }
[ -f "$BIN" ] || { echo "chief 引擎还没装：先跑 $(dirname "$(dirname "$DIR")")/setup.sh"; exit 1; }
NODE=$(sed -n 's/^exec "\([^"]*\)".*/\1/p' "$BIN")

# Antigravity 里的会话只能读项目目录和插件目录里的文件：插件文件复制过去（不用链接），主会话的规矩（plugin/skills/hub）放进 skill 的 rules/。
# sidecar 不受这个限制，直接跑这里的代码（sidecar.json 的 env 里写上这份代码在哪）。
PLUGIN_ROOT=$(cd "$DIR/../.." && pwd -P)
DEST="$CONF/plugins/chief"
if [ -L "$DEST" ]; then rm "$DEST"; fi
if [ -e "$DEST" ] && [ ! -f "$DEST/.chief" ]; then echo "$DEST 已经有了、不是 chief 装的：先挪走再装"; exit 1; fi
rm -rf "$DEST"
mkdir -p "$DEST/skills/chief-hub/rules" "$DEST/sidecars/panel"
: > "$DEST/.chief"
cp "$DIR/plugin.json" "$DEST/"
cp "$DIR/skills/chief-hub/SKILL.md" "$DEST/skills/chief-hub/"
cp "$PLUGIN_ROOT"/skills/hub/*.md "$DEST/skills/chief-hub/rules/"
cp "$DIR/sidecars/panel/run.sh" "$DEST/sidecars/panel/"
PLUGIN_ROOT="$PLUGIN_ROOT" "$NODE" -e '
  const fs = require("fs");
  const [src, dst] = process.argv.slice(1);
  const s = JSON.parse(fs.readFileSync(src, "utf8"));
  s.env = { ...(s.env ?? {}), CHIEF_PLUGIN: process.env.PLUGIN_ROOT };
  fs.writeFileSync(dst, JSON.stringify(s, null, 2) + "\n");
' "$DIR/sidecars/panel/sidecar.json" "$DEST/sidecars/panel/sidecar.json"

# 找开在 ~/chief 的项目，把 sidecar 打开、挂到这个项目下（chief session start 开的新会话在它里面）。
CHIEF_DIR="$HOME/chief" CONF="$CONF" "$NODE" -e '
  const fs = require("fs"), path = require("path");
  const conf = process.env.CONF, want = "file://" + process.env.CHIEF_DIR;
  const dir = path.join(conf, "projects");
  const hit = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((f) => {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      return !p.sidecar && (p.projectResources?.resources ?? []).some((r) => r.folderUri === want) ? [p.id] : [];
    } catch { return []; }
  })[0];
  if (!hit) { console.error("Antigravity 里还没有开在 ~/chief 的项目：在 Antigravity 里新建一个项目，文件夹选 ~/chief，再跑一遍这个脚本"); process.exit(1); }
  const file = path.join(conf, "config.json");
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}";
  const c = JSON.parse(raw);
  c.sidecars = c.sidecars ?? {};
  const before = JSON.stringify(c.sidecars["chief/panel"] ?? null);
  c.sidecars["chief/panel"] = { ...(c.sidecars["chief/panel"] ?? {}), enabled: true, projectId: hit };
  if (JSON.stringify(c.sidecars["chief/panel"]) !== before) {
    fs.writeFileSync(file + ".before-chief", raw);
    fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n");
  }
  console.log("sidecar 打开了（项目 " + hit + "）");
'
echo "装好了：Antigravity 侧边栏里有 chief 面板。开一个会话说「开 chief 消息中心」。"
