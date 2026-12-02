# 跑在不同的应用里

> Antigravity 适配是试验：面板、开会话已经跑通，在 Antigravity 里当主会话还没完整跑过。

chief 原来只跑在 Claude App 里。现在分成和应用无关的公共层，加上每个应用一份薄的适配，各个应用里功能一样。

## 公共层

- **引擎和 `chief` 命令**：收发消息、事情、问题、回复、规矩，本来就和应用无关。
- **面板**：`plugin/hooks` 只有一份。它只通过 Claude Code 插件接口（`$`）碰外面，用到的不多：读写文件、跑命令、插件存储、定时、提示、给主会话发话，画的元素只有 Box、Text、Button、Input、Select、Markdown、Code、Svg。`plugin/hosts/web` 在 Node 里把这些实现了一遍，画出来的树翻成 HTML，面板原样跑在网页里。网页只听本机，每个请求都要带令牌。
- **主会话的规矩**：`plugin/skills/hub` 只有一份。别的应用的 skill 只是一张对照表，写清楚规矩里的 App 工具在这个应用里换成什么。
- **会话操作**：`chief session start / send / list`。没有 App 会话工具的应用里，主会话和工作会话用它开会话、发消息；请求写进 `data/session-requests.jsonl`，由应用的适配去办，结果写回 `data/session-results/`。
- **会话动静**：引擎按会话编号认是哪个应用的：`local_…` 读 Claude App 的记录，UUID 读 Antigravity 的 `brain/<会话>/.system_generated/logs/transcript.jsonl`。两个应用可以同时用。
- **确认钥匙**：每个应用一把（`chief key set --host <应用>`），各自只在自己的插件存储里。已经有钥匙时再加一把，照「换了钥匙」记下来、弹通知、面板挂着提醒到你点知道了。

## 每个应用的适配

| 要应用做的 | Claude App（`plugin/`） | Antigravity（`plugin/hosts/antigravity/`） |
| --- | --- | --- |
| 面板 | Claude Code 插件 | sidecar 用 `plugin/hosts/web` 跑同一份面板，开在侧边栏 |
| 叫醒主会话 | 主会话挂 Monitor 跟 `chief events --follow` | sidecar 认出主会话（会话记录里最近跑过 `chief hub open` 的），替它挂 `chief events --follow`，新事件攒几秒用 `agentapi send-message` 发过去 |
| 开会话、发消息 | App 的 `start_session` / `send_message` | `chief session`，sidecar 用 `agentapi` 去办 |
| 核对「你说了发」 | Claude Code 标出哪句是你敲的 | sidecar 读主会话的记录：你敲的是 `USER_INPUT`，sidecar 和别的会话发的是系统消息 |
| 分诊用的便宜模型 | `$.model.complete`（Haiku） | 暂时没有，事件直接交主会话 |

主会话只能有一个：在哪个应用里开张，就是哪个。Antigravity 的 sidecar 被别处接手、被你叫停后让出来，要这边再有会话跑 `chief hub open` 才再接手。

## 装

- Claude App：照 README。
- Antigravity：先装好引擎（`plugin/setup.sh`），在 Antigravity 里建一个开在 `~/chief` 的项目，再跑 `plugin/hosts/antigravity/install.sh`。

## Antigravity 已知的限制

- 新会话只能开在 sidecar 所在项目（`~/chief`）里，不能指定目录：转交说明里写清楚去哪个仓库目录做。
- 读不到会话标题、归档没有、停在等你点的框上没有：「会话结束了」的提醒和「会话等你点」在这里不出。
- 没有分诊：每条新消息都叫醒主会话，比 Claude 那边多用一些额度。
- 面板的「去会话」跳不过去（没有能直接打开会话的链接），会改成让主会话告诉你是哪个会话。

## 下一步

- Cursor：同样的网页面板（浏览器或 VS Code 扩展里的网页视图），主会话用它的命令行在后台跑。
