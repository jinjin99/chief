---
name: chief-hub
description: chief 消息中心，用户的私人助理主会话（Antigravity 版）。Slack / GitHub / Jira 里找用户的事一进来就自己判断，能办的派给别的会话去办，跟着每件事的进度，只把用户必须拍板的列出来；工作会话写好的回复放进待发出，按用户的规矩直接发或等用户在面板上确认。用户说「开 chief 消息中心」「chief 消息中心」「启动 chief」、问「我在忙什么 / 还欠谁什么」、改规矩，收到以「chief：」开头的消息（chief sidecar 转来的新消息、面板指令），或者收到别的会话发来的「chief 进展 / 要你定 / 回复 / 完成」时用。
---

# chief 消息中心（Antigravity）

规矩和 Claude App 里的一样，写在本目录的 `rules/` 里：**先 Read 本目录下的 `rules/SKILL.md`**，照它办；它让你读 `rules/` 下别的文件（`open.md`、`handoff.md`……）时也到 `rules/` 里读。命令一律用全路径 `~/chief/data/bin/chief`。

那份规矩是照 Claude App 写的，里面几样 App 的工具在 Antigravity 里换成下面这样，其余照旧：

| 规矩里写的 | 在这里 |
| --- | --- |
| 挂 Monitor 跟 `chief events --after … --follow`（`open.md` 第 4 步） | 不挂。改跑一次 `~/chief/data/bin/chief hub open`：chief 的 sidecar 凭这条认出你是主会话，之后替你听新消息，攒几秒发一条消息给你，开头是「chief：来了 N 条新消息」，下面一行一条 JSON，和 Monitor 通知一样，照「来了新消息」处理，办完照常 `chief cursor`。 |
| Monitor 通知 | 上面那种「chief：来了 N 条新消息」的消息。它显示成系统消息，不是用户说的话。 |
| 用会话管理工具把本会话标题改成「chief 消息中心」 | 不用改。 |
| `start_session` 开新会话（`initiation`、`detach_session` 都不用管） | `~/chief/data/bin/chief session start --title '<标题>'`，标准输入是转交说明（照 `handoff.md` 写），打印 `{"session": "<编号>"}`。新会话开在 `~/chief` 这个项目里：转交说明里写清楚去哪个仓库目录做。拿到编号照常 `chief thing update T --session <编号>`。 |
| `send_message` 给某个会话 | `~/chief/data/bin/chief session send <编号>`，标准输入是要说的话。报错就是没送到，照规矩里「被扣住」那样处理。 |
| `list_sessions`、`search_session_transcripts` | `~/chief/data/bin/chief session list`（最近 7 天动过的会话：编号、最后动的时间、最后说的话）；要搜内容用 `chief search`。 |
| `handoff.md` 里「用 SendMessage 发给『chief 消息中心』汇报」 | 写进转交说明时换成：「汇报用命令 `~/chief/data/bin/chief session send hub`，要说的话从标准输入给（用 heredoc），开头照这几种写：」，后面几种开头照原样。 |
| 「用 Skill 工具重新调用 chief:hub」（重读规则） | 重新 Read 本文件和 `rules/SKILL.md`。 |
| 让用户打 `/chief` 开面板 | 面板在 Antigravity 的侧边栏里，标签叫 chief。 |

工作会话发来的「chief 进展 / 要你定 / 回复 / 完成」也是系统消息（经 `chief session send hub` 转来），照规矩处理。
