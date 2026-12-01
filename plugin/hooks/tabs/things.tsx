// 「进度」页：两栏，左边每件事一行（状态、几项办完、最近的进展），右边选中那件的进展、成果、子项、历史和操作；
// 下面是搜以前的事、稍后再说的、办完的；
// 最近 7 天它做了什么（判断、发出的回复、能撤回的），判断错了在这里说（timeline.tsx）。只看，要你动手的在「要你」页。
import type { EngineInterface as Engine, RenderChildren } from 'claude-code'

import type { SearchHit, Snapshot, ThingItemRow, ThingRow } from '../../types'
import { clearSearch, finish, openSession, search, select, setTab, snooze, tell, toggle, wake } from '../actions'
import { doneHint, type DoneHint } from '../../engine/src/shared/done'
import { timeline } from './timeline'
import { t as dict } from '../i18n'
import { ago, annotateBox, annotateButton, awake, daysLeft, gist, live, md, sentences, short, snoozed, startOfToday, tidy, wakeLabel, type Els } from '../ui'

// 稍后再说的几个快捷选项：until 是 chief thing snooze 认的写法。
// 名字在 i18n.ts 的 things.later / laterSay 里。
const LATER = [
  { key: '2h', until: '2h' },
  { key: 'tm', until: 'tomorrow 09:00' },
  { key: 'mon', until: 'next monday 09:00' },
] as const

// 子项名缩成历史里的标签：有 Jira 单号、PR 号的就用号（RTC-35441、256），没有的取前 8 个字。
function itemTag(title: string): string {
  const n = /\b[A-Z][A-Z0-9]+-\d+\b|(?<![\w.-])\d{3,}(?![\w.-])/.exec(title)
  return n ? n[0] : short(title, 8)
}

// 历史按天分组的小标题：今天、昨天，再早的写月-日。
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const day = new Date(d)
  day.setHours(0, 0, 0, 0)
  const diff = Math.round((startOfToday() - day.getTime()) / 86_400_000)
  return diff === 0 ? dict().things.today : diff === 1 ? dict().things.yesterday : `${d.getMonth() + 1}-${d.getDate()}`
}

// 几点几分（本地时间）。
function clock(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// 搜出来的链接只认普通的网址，再放进 Markdown。
const SAFE_URL = /^https?:\/\/[^\s()<>[\]]+$/

// 点开卡片先显示几条历史进展（再点「全部」看留下的所有条）。
const LOG_SHOWN = 10

// 整件事的成果先显示最近几条。
const RESULTS_SHOWN = 3

// 「现在」那段先显示几句（长的点「全文」）。
const NOW_LINES = 4

export function thingsTab($: Engine, ui: Els, s: Snapshot, opened: string[], found: { q: string; hits: SearchHit[]; error?: string } | null = null) {
  const { Box, Text, Button } = ui
  const T = dict()
  const w = T.things
  const dayStart = startOfToday()
  // 稍后再说的不算在做：收在下面「稍后再说」里。
  const active = s.things.filter(awake)
  const later = s.things.filter(snoozed).sort((a, b) => (a.snooze?.until ?? '').localeCompare(b.snooze?.until ?? ''))
  const laterOpen = opened.includes('later-list')
  const act = (t: ThingRow) => (t.session ? s.activity[t.session] : undefined)
  // 最后有动静的时间：chief 记的进展，和会话里你自己推进的，取晚的那个。
  const touched = (t: ThingRow) => {
    const a = act(t)?.at
    return a && a > t.updatedAt ? a : t.updatedAt
  }
  const staleDays = (t: ThingRow) => Math.floor((Date.now() - Date.parse(touched(t))) / 86_400_000)
  // 会话里最新说的话（它说话的时间比 chief 记的进展新时才算「最新」；收到消息不算说话）。
  // 一个会话挂着好几件事时不用它：说的是哪件看不出来，几张卡会显示同一句。
  const perSession = new Map<string, number>()
  for (const t of active) if (t.session) perSession.set(t.session, (perSession.get(t.session) ?? 0) + 1)
  const live_ = (t: ThingRow) => {
    if (t.session && (perSession.get(t.session) ?? 0) > 1) return null
    const a = act(t)
    const said = a?.saidAt ?? a?.at
    return a && a.last && said && said > t.updatedAt ? { ...a, at: said } : null
  }
  // 「最近」：chief 记的进展和会话最新说的话，取新的那个，带上时间。每张卡都有这一行。
  const latest = (t: ThingRow): { when: string; text: string; fromSession: boolean } => {
    const f = live_(t)
    if (f) return { when: ago(f.at), text: gist(tidy(f.last), 90), fromSession: true }
    return { when: ago(t.updatedAt), text: tidy(t.progress) || w.noReport, fromSession: false }
  }
  // 会话是「跳过权限」模式而主会话不是：主会话发过去的消息会被扣住。
  const bypass = (t: ThingRow) => {
    const m = act(t)?.permissionMode
    return m !== undefined && m !== null && s.hubMode !== null && (m === 'bypassPermissions') !== (s.hubMode === 'bypassPermissions')
  }

  // 这件事现在是什么状态：一个标签。要你留意的（会话等你点、过期和快到期、卡住）排前面、带颜色；
  // 等你定的问题在「要你」页，这里只给个跳过去的标签；其余是在做 / 等别人 / 几天没动静。
  type Chip = { rank: number; label: string; color?: 'error' | 'warning' | 'success'; hot: boolean }
  const asksOf = (t: ThingRow) => s.asks.filter(a => a.thing === t.id && a.status === 'open').length
  // 看起来做完了、会话结束了（和引擎同一份判断，见 engine/src/shared/done.ts）。你点了「还没完」的不再标，直到这件事又更新了。
  const ackKey = (t: ThingRow, h: DoneHint) => `ack-${h.kind}-t${t.id}-${t.updatedAt}`
  const hintOf = (t: ThingRow): DoneHint | null => {
    const h = doneHint({
      status: t.status, snoozed: snoozed(t), ...(t.session ? { session: t.session } : {}), touched: touched(t), items: t.items ?? [],
      openAsks: asksOf(t), waitingReplies: s.replies.filter(r => r.thing === t.id && (r.status === 'pending' || r.status === 'failed')).length,
      prs: (s.refs?.links?.[`t${t.id}`] ?? []).flatMap(pr => (s.refs.prs?.[pr] ? [{ pr, state: s.refs.prs[pr]!.state }] : [])),
      archived: act(t)?.archived === true,
    })
    return h && !opened.includes(ackKey(t, h)) ? h : null
  }
  const chip = (t: ThingRow): Chip => {
    if (act(t)?.waiting) return { rank: 0, label: w.sessionWaiting, color: 'error', hot: true }
    if (t.due !== undefined) {
      const n = daysLeft(t.due)
      if (n < 0) return { rank: 1, label: w.overdue(-n), color: 'error', hot: true }
      if (n === 0) return { rank: 2, label: w.dueToday, color: 'error', hot: true }
      if (n === 1) return { rank: 3, label: w.dueTomorrow, color: 'warning', hot: true }
      if (n === 2) return { rank: 4, label: w.dueAfter, color: 'warning', hot: true }
    }
    if (t.blocker) return { rank: 5, label: w.blocked, color: 'error', hot: true }
    const h = hintOf(t)
    if (h) return h.kind === 'maybe_done' ? { rank: 5.5, label: w.maybeDone, color: 'success', hot: true } : { rank: 5.6, label: w.sessionEnded, color: 'warning', hot: true }
    if (asksOf(t) > 0) return { rank: 6, label: w.waitingYou, color: 'warning', hot: false }
    if (staleDays(t) >= 3) return { rank: 7, label: w.stale(staleDays(t)), hot: false }
    if (t.status === 'waiting_others') return { rank: 8, label: w.waitingOthers, hot: false }
    return { rank: 9, label: w.doing, hot: false }
  }
  const sorted = [...active].sort((a, b) => chip(a).rank - chip(b).rank || touched(b).localeCompare(touched(a)))
  const hot = sorted.filter(t => chip(t).hot)
  const rest = sorted.filter(t => !chip(t).hot)
  const done = s.things.filter(t => !live(t) && Date.parse(t.updatedAt) >= dayStart - 6 * 86_400_000).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const doneOpen = opened.includes('done-list')

  const goSession = (t: ThingRow) => openSession($, t.session ?? '', t.title)

  // 一段话分成几行：一句一行，不止一句时前面加「·」；max 给了就只显示前几句。
  const lines = (key: string, text: string, opts: { dim?: boolean; max?: number } = {}) => {
    const all = sentences(text)
    const shown = opts.max === undefined ? all : all.slice(0, opts.max)
    return (
      <Box flexDirection="column">
        {shown.map((x, i) => <Text key={`${key}-${i}`} size="footnote" dimColor={opts.dim} wrap="wrap">{all.length > 1 ? `· ${x}` : x}</Text>)}
      </Box>
    )
  }

  // 子项：一行状态、标题、最近的进展（办完的不写进展），下面一行是它的成果（PR 链接这些）。
  const closedItem = (x: ThingItemRow) => x.status === 'done' || x.status === 'dropped'
  const itemRow = (t: ThingRow, x: ThingItemRow) => closedItem(x) ? (
    // 办完、不做了的：一行标题，后面跟它的成果。
    <Box key={`it${t.id}-${x.id}`} flexDirection="column">
      <Text size="footnote" wrap="wrap">
        <Text color={x.status === 'done' ? 'success' : undefined} dimColor={x.status !== 'done'}>{x.status === 'done' ? '✓ ' : '✕ '}</Text>
        <Text dimColor={x.status === 'dropped'}>{x.title}</Text>
      </Text>
      {(x.results ?? []).length > 0 && <Box paddingLeft="md">{md(ui, tidy((x.results ?? []).join('；'), true), true)}</Box>}
    </Box>
  ) : (
    // 没办完的：各自一个浅框（等别人的框是黄的），状态和标题一行，下面缩进写进展（一句一行），再下面是成果。
    <Box key={`it${t.id}-${x.id}`} flexDirection="column" gap="xs" borderStyle="round" borderColor={x.status === 'waiting_others' ? 'warning' : 'inactive'} borderDimColor paddingX="md" paddingY="sm">
      <Text size="footnote" wrap="wrap">
        <Text color={x.status === 'waiting_others' ? 'warning' : undefined} dimColor={x.status !== 'waiting_others'}>{w.itemStatus[x.status]}{T.gap}</Text>
        <Text weight="semibold">{x.title}</Text>
      </Text>
      {x.progress && <Box paddingLeft="md">{lines(`ip${t.id}-${x.id}`, x.progress, { dim: true })}</Box>}
      {(x.results ?? []).length > 0 && <Box paddingLeft="md">{md(ui, tidy((x.results ?? []).join('；'), true))}</Box>}
    </Box>
  )
  // 历史进展：默认收着；点开按天分组，新的在上，先显示 LOG_SHOWN 条，连着一样的只留一条。
  // 一条写成「几点 · 哪个子项 · 头两句」：子项名缩成标签放前面；并进、加子项这类操作记录是灰的小字。
  const historyBlock = (t: ThingRow) => {
    const all = [...t.log].reverse().filter((l, i, xs) => !(i === 0 && l.text === t.progress) && (i === 0 || xs[i - 1]!.text !== l.text))
    const key = `log-t${t.id}`
    const full = opened.includes(key)
    const shown = full ? all : all.slice(0, LOG_SHOWN)
    const days: { label: string; rows: typeof shown }[] = []
    for (const l of shown) {
      const label = dayLabel(l.at)
      if (days.at(-1)?.label === label) days.at(-1)!.rows.push(l)
      else days.push({ label, rows: [l] })
    }
    return (
      <Box flexDirection="column" gap="sm">
        {days.map(d => (
          <Box key={`ld${t.id}-${d.label}`} flexDirection="column" gap="xs">
            <Text size="caption" weight="semibold" dimColor>{d.label}</Text>
            {d.rows.map((l, i) => {
              const e = logEntry(t, l.text)
              return (
                <Box key={`lg${t.id}-${d.label}-${i}`} flexDirection="row" gap="sm" alignItems="flex-start">
                  <Text size="caption" dimColor>{clock(l.at)}</Text>
                  <Box flexShrink={1}>
                    <Text size="footnote" dimColor={e.op} wrap="wrap">
                      {e.tag && <Text weight="semibold" dimColor={!e.op}>{e.tag}{T.gap}</Text>}
                      {e.op ? e.body : sentences(e.body).slice(0, 2).join(' ')}
                    </Text>
                  </Box>
                </Box>
              )
            })}
          </Box>
        ))}
        {all.length > LOG_SHOWN && <Box flexDirection="row"><Button key={key} plain onPress={() => toggle($, key)}>{full ? T.less : w.historyAll(all.length)}</Button></Box>}
      </Box>
    )
  }

  // 一条历史：开头的「子项名」拆成标签（有单号、PR 号的用号，没有的取前几个字），「结果：」标成成果，操作记录标出来。
  const logEntry = (t: ThingRow, text: string): { tag: string; body: string; op: boolean } => {
    let body = tidy(text)
    let tag = ''
    const m = /^「([^」]+)」\s*/.exec(body)
    if (m) {
      tag = itemTag(m[1]!)
      body = body.slice(m[0].length)
    }
    if (/^结果[：:]/.test(body)) {
      tag = tag ? `${tag} · ${w.outcomes}` : w.outcomes
      body = body.replace(/^结果[：:]\s*/, '')
    }
    const op = /^(并进了|加了子项|稍后再说|提前拿出来|你撤回了|办完了$|不做了$)/.test(body)
    return { tag, body, op }
  }

  // 稍后再说：三个快捷选项。
  const laterChoices = (t: ThingRow) => (
    <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
      <Text size="footnote" dimColor>{w.laterWhen}</Text>
      {LATER.map(c => (
        <Button key={`sn${c.key}-${t.id}`} onPress={() => { void toggle($, `sn-${t.id}`); void snooze($, t, c.until, w.laterSay[c.key]) }}>{w.later[c.key]}</Button>
      ))}
    </Box>
  )

  // ── 两栏：左边每件事一行（点了选中），右边选中那件的进展、成果、子项、历史和操作。面板窄时自动排成上下。 ──
  // 选中的记在 opened 里（sel-t<号>），没选过或选中的已经不在了，就选排在最前的那件。
  const picked = opened.filter(k => k.startsWith('sel-t')).map(k => Number(k.slice(5))).at(-1)
  const sel = sorted.find(t => t.id === picked) ?? sorted[0]

  const doneCount = (t: ThingRow) => {
    const items = (t.items ?? []).filter(x => x.status !== 'dropped')
    return items.length === 0 ? '' : w.itemsDone(items.filter(x => x.status === 'done').length, items.length)
  }

  // 左栏一行：状态、标题、几项办完；下面一行最近的进展（会话在等你点、卡住的写这个）。
  const listRow = (t: ThingRow) => {
    const c = chip(t)
    const on = sel?.id === t.id
    const l = latest(t)
    const line = act(t)?.waiting ? `${w.asksYou}${act(t)!.waiting}` : t.blocker ? w.blockedOn(t.blocker) : l.text
    return (
      <Box key={`t${t.id}`} flexDirection="column" borderStyle="round" borderColor={on ? 'claude' : c.hot ? c.color : 'inactive'} paddingX="sm" paddingY="xs" marginTop="xs">
        <Text size="caption" wrap="truncate-end"><Text color={c.color} dimColor={c.color === undefined}>{c.label}</Text>{doneCount(t) ? <Text dimColor>{T.gap}{doneCount(t)}</Text> : null}</Text>
        <Button key={`tg${t.id}`} plain onPress={() => select($, 'sel-t', `sel-t${t.id}`)}>
          <Text weight="semibold">{short(t.title, 60)}</Text>
        </Button>
        <Text size="footnote" dimColor={!(act(t)?.waiting || t.blocker)} color={act(t)?.waiting || t.blocker ? 'error' : undefined} wrap="truncate-end">{line}</Text>
      </Box>
    )
  }

  // 详情里的一段：浅框 + 不灰的小标题，段和段之间分得开。
  const block = (label: string, body: RenderChildren) => (
    <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="inactive" borderDimColor paddingX="md" paddingY="sm">
      <Text size="footnote" weight="semibold">{label}</Text>
      {body}
    </Box>
  )

  // 右栏：选中那件做到哪了。操作只留三个：去会话、办完了、⋯（问进展、稍后再说、批注、不做了在 ⋯ 里）。
  const detail = (t: ThingRow) => {
    const c = chip(t)
    const more = opened.includes(`more-t${t.id}`)
    const fresh = live_(t)
    const hint = hintOf(t)
    const open = (t.items ?? []).filter(x => !closedItem(x))
    const closed = (t.items ?? []).filter(closedItem)
    const foldKey = `itc-t${t.id}`
    const fullKey = `now-t${t.id}`
    const histKey = `hist-t${t.id}`
    const nowText = fresh ? fresh.last : t.progress
    const long = sentences(nowText).length > NOW_LINES
    return (
      <Box flexDirection="column" gap="md">
        <Box flexDirection="column" gap="xs">
          <Text size="heading" weight="semibold" wrap="wrap">{t.title}</Text>
          <Text size="caption" wrap="wrap">
            <Text color={c.color} dimColor={c.color === undefined}>{c.label}</Text>
            {t.due ? <Text dimColor>{T.gap}{w.dueOn(t.due)}</Text> : null}
            {doneCount(t) ? <Text dimColor>{T.gap}{doneCount(t)}</Text> : null}
            {t.session ? <Text dimColor>{T.gap}{ago(touched(t))}</Text> : null}
          </Text>
          {hint && (
            <Box flexDirection="column" gap="xs">
              <Text size="footnote" color={hint.kind === 'maybe_done' ? 'success' : 'warning'} wrap="wrap">
                {hint.kind === 'session_ended' ? w.sessionEndedWhy : hint.why === 'items' ? w.maybeDoneItems : w.maybeDonePrs(hint.prs.join('、'))}
              </Text>
              <Box flexDirection="row" gap="sm" flexWrap="wrap">
                <Button key={`hd${t.id}`} variant="primary" onPress={() => finish($, t, 'done')}>{w.done}</Button>
                <Button key={`hn${t.id}`} plain onPress={() => toggle($, ackKey(t, hint))}>{w.notYet}</Button>
              </Box>
            </Box>
          )}
          {act(t)?.waiting && <Text size="footnote" color="error" wrap="wrap"><Text dimColor>{w.asksYou}</Text>{act(t)!.waiting}</Text>}
          {t.blocker && <Text size="footnote" color="error" wrap="wrap">{w.blockedOn(t.blocker)}</Text>}
          {asksOf(t) > 0 && <Box flexDirection="row"><Button key={`ti${t.id}`} plain onPress={() => setTab($, 'now')}>{w.toInbox(asksOf(t))}</Button></Box>}
          <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
            {t.session && <Button key={`ot${t.id}`} variant="primary" onPress={() => goSession(t)}>{act(t)?.waiting ? w.answer : w.goSession}</Button>}
            <Button key={`dn${t.id}`} onPress={() => finish($, t, 'done')}>{w.done}</Button>
            <Button key={`mo${t.id}`} plain onPress={() => toggle($, `more-t${t.id}`)}>{T.more}</Button>
          </Box>
          {more && (
            <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
              {t.session && <Button key={`aask${t.id}`} onPress={() => tell($, `chief：转告事情 #${t.id}：现在进展怎么样？还差什么，能不能按时完成？`, w.askProgress)}>{w.askProgress}</Button>}
              <Button key={`sl${t.id}`} onPress={() => toggle($, `sn-${t.id}`)}>{w.laterButton}</Button>
              {annotateButton($, ui, `t${t.id}`, opened)}
              <Button key={`dr${t.id}`} onPress={() => finish($, t, 'dropped')}>{w.drop}</Button>
            </Box>
          )}
          {opened.includes(`sn-${t.id}`) && laterChoices(t)}
          {annotateBox($, ui, `t${t.id}`, `【事情 #${t.id} ${t.title}】`, opened)}
          {bypass(t) && <Text size="caption" color="warning" wrap="wrap">{w.bypass}</Text>}
        </Box>
        {/* 现在：只放一段，会话自己说的比主会话记的新就用会话的；长的先显示几行，点「全文」看全部。 */}
        {nowText && block(fresh ? w.sessionSaid(ago(fresh.at)) : `${w.nowLabel} · ${ago(t.updatedAt)}`, (
          <Box flexDirection="column">
            {long && !opened.includes(fullKey)
              ? lines(`now${t.id}`, nowText, { max: NOW_LINES })
              : fresh ? md(ui, tidy(nowText, true)) : lines(`now${t.id}`, nowText)}
            {long && <Box flexDirection="row"><Button key={fullKey} plain onPress={() => toggle($, fullKey)}>{opened.includes(fullKey) ? T.less : w.fullText}</Button></Box>}
          </Box>
        ))}
        {t.next && block(w.next, lines(`nx${t.id}`, t.next))}
        {(t.items ?? []).length > 0 && block(w.items, (
          <Box flexDirection="column" gap="sm">
            {open.map(x => itemRow(t, x))}
            {closed.length > 0 && (open.length === 0 || opened.includes(foldKey)
              ? closed.map(x => itemRow(t, x))
              : <Box flexDirection="row"><Button key={foldKey} plain onPress={() => toggle($, foldKey)}>{`▸ ${w.itemsClosed(closed.length)}`}</Button></Box>)}
          </Box>
        ))}
        {(t.results ?? []).length > 0 && block(w.outcomes, outcomes(t))}
        {t.log.length > 1 && (
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row"><Button key={histKey} plain onPress={() => toggle($, histKey)}>{`${opened.includes(histKey) ? '▾' : '▸'} ${w.history}`}</Button></Box>
            {opened.includes(histKey) && historyBlock(t)}
          </Box>
        )}
      </Box>
    )
  }

  // 整件事自己的成果（子项的成果写在子项下面）：先显示最近几条，其余点「全部」。
  const outcomes = (t: ThingRow) => {
    const all = [...(t.results ?? [])].reverse()
    const key = `res-t${t.id}`
    return (
      <Box flexDirection="column">
        {(opened.includes(key) ? all : all.slice(0, RESULTS_SHOWN)).map((r, i) => <Box key={`rs${t.id}-${i}`}>{md(ui, tidy(r, true))}</Box>)}
        {all.length > RESULTS_SHOWN && <Box flexDirection="row"><Button key={key} plain onPress={() => toggle($, key)}>{opened.includes(key) ? T.less : w.historyAll(all.length)}</Button></Box>}
      </Box>
    )
  }

  const column = (key: string, grow: number, title: RenderChildren, body: RenderChildren) => (
    <Box key={key} flexDirection="column" flexGrow={grow} flexShrink={1} width={0} minWidth={32} gap="xs">
      {title}
      {body}
    </Box>
  )

  // 搜出来的：是什么、哪天、对上的那段；有链接给链接，有会话能跳过去。
  const hitRow = (hit: SearchHit, i: number) => (
    <Box key={`sh${i}`} flexDirection="column">
      <Text size="caption" dimColor wrap="truncate-end">{w.hit[hit.kind]} · {hit.date.slice(0, 10)}{hit.archived ? w.archived : ''} · {short(hit.title, 40)}</Text>
      <Text size="footnote" wrap="wrap">{hit.snippet}</Text>
      {((hit.url && SAFE_URL.test(hit.url)) || hit.session) && (
        <Box flexDirection="row" gap="sm" alignItems="center">
          {hit.url && SAFE_URL.test(hit.url) && md(ui, `[${w.openLink}](${hit.url})`)}
          {hit.session && <Button key={`shs${i}`} plain onPress={() => openSession($, hit.session ?? '', hit.title)}>{w.toSession}</Button>}
        </Box>
      )}
    </Box>
  )

  // 收起来的一段：▸ 标题 · 数量，点开才画内容。
  const fold = (key: string, isOpen: boolean, title: string, body: RenderChildren) => (
    <Box flexDirection="column">
      <Box marginTop="lg" marginBottom="xs">
        <Button key={key} plain onPress={() => toggle($, key)}>{`${isOpen ? '▾' : '▸'} ${title}`}</Button>
      </Box>
      {isOpen && <Box flexDirection="column" borderStyle="round" borderColor="inactive" paddingX="md" paddingY="sm" gap="xs">{body}</Box>}
    </Box>
  )

  const section = (title: string, n: number) => (
    <Box marginTop="lg" marginBottom="xs"><Text size="footnote" weight="semibold">{title} · {n}</Text></Box>
  )

  return (
    <Box flexDirection="column" marginTop="sm">
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
        <Text size="caption" dimColor>{w.summary(active.length, hot.length, done.length)}</Text>
        <Button key="progress" plain onPress={() => tell($, 'chief：问一遍各事情的最新进展', w.askProgress)}>{w.askAll}</Button>
      </Box>

      {'Input' in ui && (
        <Box width="100%" marginTop="sm">
          <ui.Input key="search" placeholder={w.searchPlaceholder} submitLabel={w.search}
            onSubmit={(v: string) => { if (v.trim()) void search($, v.trim()) }} />
        </Box>
      )}
      {found && (
        <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX="md" paddingY="sm" gap="sm" marginTop="sm">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Text weight="semibold">{w.found(short(found.q, 20), found.hits.length)}</Text>
            <Button key="search-clear" plain onPress={() => clearSearch($)}>✕</Button>
          </Box>
          {found.error && <Text size="footnote" color="error" wrap="wrap">{w.searchFailed(found.error)}</Text>}
          {!found.error && found.hits.length === 0 && <Text size="footnote" dimColor>{w.notFound}</Text>}
          {found.hits.map(hitRow)}
        </Box>
      )}

      {active.length === 0 && <Box marginTop="sm"><Text dimColor>{w.none}</Text></Box>}
      {sel && (
        <Box flexDirection="row" flexWrap="wrap" gap="lg" alignItems="flex-start" marginTop="sm">
          {column('col-list', 2, null, (
            <Box flexDirection="column">
              {hot.map(listRow)}
              {rest.length > 0 && hot.length > 0 && section(w.moving, rest.length)}
              {rest.map(listRow)}
            </Box>
          ))}
          {column('col-detail', 3, null, <Box borderStyle="round" borderColor="claude" paddingX="md" paddingY="sm" marginTop="xs">{detail(sel)}</Box>)}
        </Box>
      )}

      {done.length > 0 && (
        <Box flexDirection="column">
          <Box marginTop="lg" marginBottom="xs">
            <Button key="done-list" plain onPress={() => toggle($, 'done-list')}>{`${doneOpen ? '▾' : '▸'} ${w.doneList(done.length)}`}</Button>
          </Box>
          {doneOpen && (
            <Box flexDirection="column" borderStyle="round" borderColor="inactive" paddingX="md" paddingY="sm" gap="xs">
              {done.map(t => <Text key={`dd${t.id}`} size="footnote" wrap="truncate-end"><Text color="success">✓ </Text>{t.title}</Text>)}
            </Box>
          )}
        </Box>
      )}

      {later.length > 0 && fold('later-list', laterOpen, w.laterList(later.length), later.map(t => (
        <Box key={`lt${t.id}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          <Box flexGrow={1} flexShrink={1}>
            <Text size="footnote" wrap="truncate-end">{t.title}<Text dimColor>{w.wakeAt(wakeLabel(t.snooze?.until ?? ''))}</Text></Text>
          </Box>
          <Button key={`wk${t.id}`} onPress={() => wake($, t)}>{w.wakeNow}</Button>
        </Box>
      )))}

      {timeline($, ui, s, opened)}
    </Box>
  )
}
