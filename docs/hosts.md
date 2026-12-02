# 跑在不同的应用里

chief 原来只跑在 Claude App 里。现在拆成两层：和应用无关的公共层，加上每个应用一份薄的适配。目标是各个应用里功能一样。

## 哪些和应用有关

chief 靠应用做六件事，其余都在引擎和 `chief` 命令里，跟应用无关：

| 要应用做的 | Claude App | Antigravity |
| --- | --- | --- |
| 叫醒主会话 | 主会话自己挂 Monitor 跟 `chief events --follow` | sidecar 跟 `chief events --follow`，有新事件就 `agentapi send-message` 给主会话 |
| 开工作会话、给会话发消息 | 主会话用 App 的 `start_session` / `send_message` | 主会话和工作会话跑 `chief session start / send`，sidecar 用 `agentapi` 去办 |
| 看会话的动静（说了什么、停没停、归档没有） | 读 App 的会话记录 | 读 `~/.gemini/antigravity/brain/<会话>/.system_generated/logs/transcript.jsonl` |
| 面板 | Claude Code 插件（TSX） | sidecar 的网页，开在侧边栏 |
| 确认钥匙、核对「你说了发」 | 插件存储；Claude Code 标出哪句是你敲的 | sidecar 的数据目录；会话记录里你敲的是 `USER_EXPLICIT`，sidecar 发的是 `SYSTEM_MESSAGE` |
| 分诊用的便宜模型 | `$.model.complete`（Haiku） | 暂不分诊，事件直接交主会话 |

## 公共层

- **引擎和 `chief` 命令**：不变。新加：
  - `chief snapshot`：面板要的那一份数据（原来插件的 `hooks/data.ts` 自己读文件算），算法在 `engine/src/shared/snapshot.ts`，Claude 面板和网页面板用同一份。
  - `chief host`：现在跑在哪个应用（`config.json` 的 `host`，`claude` / `antigravity`）。会话动静按它选读法（`engine/src/hosts/`）。
  - `chief session start / send / list`：不靠应用自带工具的会话操作。请求写进 `data/session-requests.jsonl`，由应用的适配去办，结果写回 `data/session-results.json`。Claude App 不用它（主会话直接用 App 的工具）。
- **面板的逻辑**：「要你」怎么排（`inbox.ts`）、测评怎么算、文字怎么整理（`tidy`、`sentences`）、两种语言的字典，搬到 `engine/src/shared/`，两种面板都 import。按钮背后都是 `chief` 命令，本来就是公共的。
- **主会话的规矩**：`skills/hub/` 里写「派活」「转告」「看会话」这些动作，不写某个应用的工具名；每个应用一份 `skills/hub/hosts/<应用>.md` 写这些动作在这个应用里怎么做。

## 适配

- `plugin/`：Claude Code 插件，原样。
- `hosts/antigravity/`：Antigravity 插件，`plugin.json` 加一个 sidecar（`sidecars/chief/`）和 hub skill。sidecar 是一个 Node 进程，用引擎装好的 tsx 跑，做四件事：叫醒主会话、办会话请求、网页面板、确认钥匙。

## 顺序

1. 公共层：`chief snapshot`、`chief host`、会话动静按应用读、`chief session`。
2. Antigravity sidecar：叫醒主会话、办会话请求、最小的面板（要你页）、钥匙。
3. 网页面板补齐：进度、规矩、设置，和 Claude 面板功能一样。
4. 主会话规矩按动作改写，加 `hosts/antigravity.md`。
5. Cursor。

## Antigravity 已知的限制

- 新会话只能开在 sidecar 所在项目的文件夹里，不能指定目录。工作会话在转交说明里写清楚去哪个目录做。
- 没有列出会话的接口，`chief session list` 扫 `brain/` 目录。
- `get-conversation-metadata` 不给标题、状态、输出，这些都从会话记录里读。
